import {
    OrigemAgendamento,
    OrigemConclusaoAgendamento,
    Prisma,
    StatusAgendamento,
    StatusPacoteCliente,
} from '@prisma/client';
import { differenceInCalendarDays } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import {
    getAgendamentoConfig,
    getRetroativoMaxDias,
} from '../config/agendamento';
import { getVinculoAutomaticoWhatsappEnabled } from '../config/vinculo-automatico-whatsapp';
import {
    calcularCorteAutoConclusao,
    estaDentroDaJanelaEstorno,
    getAutoConclusaoConfig,
} from '../config/auto-conclusao';
import { AppError } from '../lib/app-error';
import {
    notificarAutoConclusao,
    type SnapshotAutoConclusao,
} from '../lib/auto-conclusao-events';
import * as agendamentoRepository from '../repositories/agendamento.repository';
import type { FiltrosListagemAgendamentos } from '../repositories/agendamento.repository';
import * as bloqueioRepository from '../repositories/bloqueio.repository';
import * as clienteRepository from '../repositories/cliente.repository';
import { listarReservasDaFila } from '../repositories/fila-espera.repository';
import * as loteAgendamentoRepository from '../repositories/loteAgendamento.repository';
import * as pacoteRepository from '../repositories/pacote.repository';
import * as pacoteClienteRepository from '../repositories/pacoteCliente.repository';
import * as servicoRepository from '../repositories/servico.repository';
import { enfileirarSincronizacao } from '../google-calendar/sync.service';
import { isAgendamentoConcluido } from '../utils/agendamento';
import { measureConfirmationPhase } from '../utils/confirmation-timing';
import { TIME_ZONE as HORARIO_TIME_ZONE } from './horario-funcionamento.service';
import { estaDentroDoHorarioDeAlmoco } from './horario-funcionamento';
import * as horarioFuncionamentoService from './horario-funcionamento.service';
import {
    nomeDoAtendimento,
    somarPrecos,
    validarAdicional,
} from '../utils/servico-adicional';

export const TIME_ZONE = HORARIO_TIME_ZONE;

function notificarSnapshotAutoConclusao(
    agendamento: SnapshotAutoConclusao,
    statusPacoteCliente?: StatusPacoteCliente | null,
): void {
    const snapshot: SnapshotAutoConclusao = {
        id: agendamento.id,
        pacoteClienteId: agendamento.pacoteClienteId,
        servicoId: agendamento.servicoId,
        status: agendamento.status,
        concluido: agendamento.concluido,
        dataHoraInicio: agendamento.dataHoraInicio,
        dataHoraFim: agendamento.dataHoraFim,
    };
    if (statusPacoteCliente !== undefined) {
        snapshot.statusPacoteCliente = statusPacoteCliente;
    } else if (!agendamento.pacoteClienteId) {
        snapshot.statusPacoteCliente = null;
    }
    notificarAutoConclusao({ tipo: 'agendamento', agendamento: snapshot });
}

function notificarPacoteAutoConclusao(
    pacoteClienteId: string,
    status: StatusPacoteCliente,
): void {
    notificarAutoConclusao({
        tipo: 'pacote-cliente',
        pacoteClienteId,
        status,
    });
}

async function enfileirarSemFalhar(ids: string[]): Promise<void> {
    try {
        await enfileirarSincronizacao(ids);
    } catch {
        console.error('[GOOGLE CALENDAR] Falha ao enfileirar agendamentos.');
    }
}

export function formatarAntecedenciaMinima(minutos: number): string {
    if (minutos % 60 === 0) {
        const horas = minutos / 60;
        return `${horas} ${horas === 1 ? 'hora' : 'horas'}`;
    }

    return `${minutos} ${minutos === 1 ? 'minuto' : 'minutos'}`;
}

export function origemParaPersistencia(
    origem: 'PAINEL' | 'GEMINI',
): OrigemAgendamento {
    return origem === 'GEMINI'
        ? OrigemAgendamento.WHATSAPP_IA
        : OrigemAgendamento.PAINEL;
}

interface CriarAgendamentoBaseData {
    clienteId: string;
    servicoId: string;
    servicoAdicionalId?: string | null;
    pacoteId?: string;
    pacoteClienteId?: string;
    dataHoraInicio: string;
    permitirForaDoExpediente?: boolean;
}

export interface CriarAgendamentoPainelData extends CriarAgendamentoBaseData {
    origem?: 'PAINEL';
    registroRetroativo?: boolean;
    permitirEncaixe?: boolean;
}

export interface CriarAgendamentoGeminiData extends CriarAgendamentoBaseData {
    origem: 'GEMINI';
    registroRetroativo?: never;
}

type CriarAgendamentoData =
    | CriarAgendamentoPainelData
    | CriarAgendamentoGeminiData;

interface ValidarAntecedenciaOptions {
    minAntecedenciaMinutos?: number;
    politicaAntecedencia?: 'PADRAO' | 'APENAS_FUTURO' | 'IGNORAR';
}

export enum MotivoFallbackVinculoAutomaticoWhatsapp {
    SEM_CICLO = 'SEM_CICLO',
    SERVICO_FORA_DO_PACOTE = 'SERVICO_FORA_DO_PACOTE',
    SEM_SALDO = 'SEM_SALDO',
    SEM_NUMERO_LIVRE = 'SEM_NUMERO_LIVRE',
}

export interface ResultadoCriacaoAgendamento {
    agendamento: agendamentoRepository.AgendamentoComRelacoes;
    pacote?: { numero: number; total: number };
}

interface SlotLote {
    data: string;
    horario: string;
}

interface LoteAgendamentoData {
    clienteId: string;
    servicoId: string;
    pacoteId?: string;
    pacoteClienteId?: string;
    slots: SlotLote[];
    origem?: 'PAINEL' | 'GEMINI';
}

function montarDataHoraInicio(slot: SlotLote): string {
    return `${slot.data}T${slot.horario}:00-03:00`;
}

interface AtualizarAgendamentoData {
    clienteId: string;
    servicoId: string;
    /** Ausente mantém o adicional atual; null remove. */
    servicoAdicionalId?: string | null;
    pacoteId?: string;
    dataHoraInicio: string;
    status: StatusAgendamento;
    notificarCliente?: boolean;
    permitirForaDoExpediente?: boolean;
    permitirEncaixe?: boolean;
    origem?: 'PAINEL' | 'GEMINI';
}

type MotivoForaDoExpediente =
    | 'fora_funcionamento'
    | 'dia_fechado'
    | 'almoco'
    | 'bloqueio_total'
    | 'bloqueio_so_painel';

function converterParaData(valor: string): Date {
    const possuiTimezoneExplicito = /(?:Z|[+-]\d{2}:\d{2})$/i.test(valor);

    if (!possuiTimezoneExplicito) {
        throw new AppError(
            'Data/hora de início deve incluir timezone explícito (ex: 2026-06-30T01:00:00-03:00 ou 2026-06-30T04:00:00Z).',
            400,
        );
    }

    const data = new Date(valor);

    if (Number.isNaN(data.getTime())) {
        throw new AppError('Data/hora de início inválida.', 400);
    }

    return data;
}

function adicionarMinutos(data: Date, minutos: number): Date {
    return new Date(data.getTime() + minutos * 60 * 1000);
}

function formatarDataHoraBrasilia(data: Date): string {
    return new Intl.DateTimeFormat('pt-BR', {
        timeZone: TIME_ZONE,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).format(data);
}

function formatarDataBrasilia(data: Date): string {
    return new Intl.DateTimeFormat('pt-BR', {
        timeZone: TIME_ZONE,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
    }).format(data);
}

function formatarHorarioBrasilia(data: Date): string {
    return new Intl.DateTimeFormat('pt-BR', {
        timeZone: TIME_ZONE,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).format(data);
}

function formatarHorarioCompletoTemplate(
    data: Date,
    incluirDiaSemana: boolean,
): string {
    const dataFormatada = new Intl.DateTimeFormat('pt-BR', {
        ...(incluirDiaSemana ? { weekday: 'long' as const } : {}),
        day: '2-digit',
        month: '2-digit',
        timeZone: TIME_ZONE,
    }).format(data);

    return `${dataFormatada} às ${formatarHorarioBrasilia(data)}`;
}

function formatarMinutosComoHorario(minutos: number): string {
    const horas = Math.floor(minutos / 60);
    const minutosRestantes = minutos % 60;
    return `${String(horas).padStart(2, '0')}h${String(minutosRestantes).padStart(2, '0')}`;
}

async function enviarMensagemRemarcacao(
    telefone: string | null,
    nomeCliente: string,
    nomeServico: string,
    dataHoraInicio: Date,
): Promise<void> {
    if (!telefone) {
        return;
    }

    const barberPhone =
        process.env.BARBER_PHONE?.trim() || 'o barbeiro diretamente';

    const { addToHistory } = await import('./gemini.service');
    const { enviarNotificacaoWhatsApp } =
        await import('./whatsapp-notification.service');
    const mensagem = await enviarNotificacaoWhatsApp(
        'reagendamento',
        telefone,
        {
            nomeCliente,
            novaData: formatarDataBrasilia(dataHoraInicio),
            novoHorario: formatarHorarioBrasilia(dataHoraInicio),
            novoHorarioCompleto: formatarHorarioCompletoTemplate(
                dataHoraInicio,
                true,
            ),
            servico: nomeServico,
            contatoBarbeiro: barberPhone,
        },
    );
    if (mensagem) {
        addToHistory(telefone, 'model', mensagem);
    }
}

async function enviarMensagemCancelamento(
    telefone: string | null,
    nomeCliente: string,
    nomeServico: string,
    dataHoraInicio: Date,
): Promise<void> {
    if (!telefone) {
        return;
    }

    const barberPhone =
        process.env.BARBER_PHONE?.trim() || 'o barbeiro diretamente';

    const { addToHistory } = await import('./gemini.service');
    const { enviarNotificacaoWhatsApp } =
        await import('./whatsapp-notification.service');
    const mensagem = await enviarNotificacaoWhatsApp('cancelamento', telefone, {
        nomeCliente,
        data: formatarDataBrasilia(dataHoraInicio),
        horario: formatarHorarioBrasilia(dataHoraInicio),
        dataHoraCompleta: formatarHorarioCompletoTemplate(
            dataHoraInicio,
            false,
        ),
        servico: nomeServico,
        contatoBarbeiro: barberPhone,
    });
    if (mensagem) {
        addToHistory(telefone, 'model', mensagem);
    }
}

function validarAntecedenciaMinima(
    dataHoraInicio: Date,
    options: ValidarAntecedenciaOptions = {},
): void {
    if (options.politicaAntecedencia === 'IGNORAR') {
        return;
    }

    const agora = toZonedTime(new Date(), TIME_ZONE);
    const inicioEmBrasilia = toZonedTime(dataHoraInicio, TIME_ZONE);

    if (inicioEmBrasilia.getTime() <= agora.getTime()) {
        throw new AppError('Agendamento não pode ser feito no passado.', 422);
    }

    if (options.politicaAntecedencia === 'APENAS_FUTURO') {
        return;
    }

    const diferencaEmMilissegundos =
        inicioEmBrasilia.getTime() - agora.getTime();
    const minAntecedenciaMinutos =
        options.minAntecedenciaMinutos ??
        getAgendamentoConfig().minAntecedenciaMinutos;

    if (diferencaEmMilissegundos < minAntecedenciaMinutos * 60 * 1000) {
        throw new AppError(
            `Agendamento deve ser feito com no mínimo ${formatarAntecedenciaMinima(minAntecedenciaMinutos)} de antecedência.`,
            422,
        );
    }
}

function validarLimiteRetroativo(dataHoraInicio: Date): void {
    const limiteDias = getRetroativoMaxDias();
    const agora = new Date();
    const diasRetroativos = differenceInCalendarDays(
        toZonedTime(agora, TIME_ZONE),
        toZonedTime(dataHoraInicio, TIME_ZONE),
    );

    if (diasRetroativos > limiteDias) {
        throw new AppError(
            `Registro retroativo excede o limite de ${limiteDias} dias.`,
            422,
            {
                code: 'RETROATIVO_FORA_DO_LIMITE',
                limiteDias,
            },
        );
    }
}

async function validarHorarioFuncionamento(
    dataHoraInicio: Date,
    dataHoraFim: Date,
    permiteExtensaoFechamento: boolean,
    configuracaoCarregada?: horarioFuncionamentoService.HorarioFuncionamentoConfig[],
): Promise<horarioFuncionamentoService.HorarioFuncionamentoConfig> {
    const configuracao =
        configuracaoCarregada ??
        (await horarioFuncionamentoService.carregarConfiguracao());
    const horario =
        horarioFuncionamentoService.obterHorarioFuncionamentoComConfiguracao(
            configuracao,
            dataHoraInicio,
        );

    if (!horario) {
        throw new AppError(
            'Barbearia funciona de segunda a sexta, das 9h às 20h, e sábado, das 8h às 17h (horário de Brasília).',
            422,
        );
    }

    if (
        !horarioFuncionamentoService.estaDentroDoHorarioDoAgendamentoComConfiguracao(
            [horario],
            dataHoraInicio,
            dataHoraFim,
            permiteExtensaoFechamento,
        )
    ) {
        throw new AppError(
            'Agendamento deve estar dentro do horário de funcionamento: segunda a sexta, das 9h às 20h, e sábado, das 8h às 17h (horário de Brasília).',
            422,
        );
    }

    return horario;
}

function validarNaoInterceptaAlmoco(
    dataHoraInicio: Date,
    dataHoraFim: Date,
    horario: horarioFuncionamentoService.HorarioFuncionamentoConfig,
): void {
    if (estaDentroDoHorarioDeAlmoco(horario, dataHoraInicio, dataHoraFim)) {
        throw new AppError(
            `Agendamento não pode ocorrer no horário de almoço (${formatarMinutosComoHorario(horario.almocoInicioMinutos!)} às ${formatarMinutosComoHorario(horario.almocoFimMinutos!)}).`,
            422,
        );
    }
}

type ResultadoLeitura<T> =
    | { sucesso: true; valor: T }
    | { sucesso: false; erro: unknown };

async function capturarLeitura<T>(
    leitura: () => Promise<T>,
): Promise<ResultadoLeitura<T>> {
    try {
        return { sucesso: true, valor: await leitura() };
    } catch (erro) {
        return { sucesso: false, erro };
    }
}

async function carregarDependencias(clienteId: string, servicoId: string) {
    const [clienteResult, servicoResult] = await Promise.all([
        capturarLeitura(() => clienteRepository.buscarPorId(clienteId)),
        capturarLeitura(() => servicoRepository.buscarPorId(servicoId)),
    ]);

    if (!clienteResult.sucesso) {
        throw clienteResult.erro;
    }
    const cliente = clienteResult.valor;
    if (!cliente) {
        throw new AppError('Cliente não encontrado.', 404);
    }

    if (!servicoResult.sucesso) {
        throw servicoResult.erro;
    }
    const servico = servicoResult.valor;
    if (!servico) {
        throw new AppError('Serviço não encontrado.', 404);
    }

    return { cliente, servico };
}

async function carregarAdicional(
    principal: { aceitaAdicional?: boolean },
    adicionalId: string | null | undefined,
) {
    if (!adicionalId) return null;
    const adicional = await servicoRepository.buscarPorId(adicionalId);
    if (!adicional) {
        throw new AppError('Serviço adicional não encontrado.', 404);
    }
    validarAdicional(principal, adicional);
    return adicional;
}

/**
 * Adicional de um agendamento em edição. Mantido sem pedido explícito, ele é
 * removido se o novo serviço principal não o aceitar.
 */
async function resolverAdicionalNaEdicao(
    agendamentoExistente: agendamentoRepository.AgendamentoComRelacoes,
    data: AtualizarAgendamentoData,
    principal: { aceitaAdicional?: boolean; preco: Prisma.Decimal | null },
    servicoMudou: boolean,
) {
    const atualId = agendamentoExistente.servicoAdicionalId ?? null;
    let novoId =
        data.servicoAdicionalId === undefined
            ? atualId
            : data.servicoAdicionalId;
    if (
        data.servicoAdicionalId === undefined &&
        servicoMudou &&
        !principal.aceitaAdicional
    ) {
        novoId = null;
    }
    const adicionalMudou = novoId !== atualId;
    if (!servicoMudou && !adicionalMudou) return { dados: {}, adicionalMudou };

    const adicional = await carregarAdicional(principal, novoId);
    return {
        adicionalMudou,
        dados: {
            precoUnitario: somarPrecos(principal.preco, adicional),
            ...(adicionalMudou ? { servicoAdicionalId: novoId } : {}),
        },
    };
}

function rejeitarConflitoEncontrado(
    conflito: Awaited<ReturnType<typeof agendamentoRepository.buscarConflito>>,
    clienteId?: string,
): void {
    if (conflito) {
        if (clienteId && conflito.clienteId === clienteId) {
            throw new AppError('Você já tem agendamento nesse horário.', 409, {
                code: 'CONFLITO_HORARIO',
            });
        }
        throw new AppError('Já existe um agendamento nesse horário.', 409, {
            code: 'CONFLITO_HORARIO',
        });
    }
}

function validarMesmoDiaEmBrasilia(
    dataHoraInicio: Date,
    dataHoraFim: Date,
): void {
    const inicio = toZonedTime(dataHoraInicio, TIME_ZONE);
    const fim = toZonedTime(dataHoraFim, TIME_ZONE);

    if (
        inicio.getFullYear() !== fim.getFullYear() ||
        inicio.getMonth() !== fim.getMonth() ||
        inicio.getDate() !== fim.getDate()
    ) {
        throw new AppError(
            'Agendamento deve começar e terminar no mesmo dia (horário de Brasília).',
            422,
        );
    }
}

function coletarMotivosForaDoExpediente(
    dataHoraInicio: Date,
    dataHoraFim: Date,
    permiteExtensaoFechamento: boolean,
    origem: 'PAINEL' | 'GEMINI',
    configuracao: horarioFuncionamentoService.HorarioFuncionamentoConfig[],
    bloqueio: Awaited<ReturnType<typeof bloqueioRepository.buscarConflito>>,
): {
    motivos: MotivoForaDoExpediente[];
    bloqueio: Awaited<ReturnType<typeof bloqueioRepository.buscarConflito>>;
    horario: horarioFuncionamentoService.HorarioFuncionamentoConfig | null;
} {
    const horario =
        horarioFuncionamentoService.obterHorarioFuncionamentoComConfiguracao(
            configuracao,
            dataHoraInicio,
        );
    const motivos: MotivoForaDoExpediente[] = [];

    if (!horario) {
        motivos.push('dia_fechado');
    } else {
        if (
            !horarioFuncionamentoService.estaDentroDoHorarioDoAgendamentoComConfiguracao(
                [horario],
                dataHoraInicio,
                dataHoraFim,
                permiteExtensaoFechamento,
            )
        ) {
            motivos.push('fora_funcionamento');
        }

        if (estaDentroDoHorarioDeAlmoco(horario, dataHoraInicio, dataHoraFim)) {
            motivos.push('almoco');
        }
    }

    if (bloqueio && (origem === 'GEMINI' || bloqueio.escopo !== 'SO_PAINEL')) {
        motivos.push(
            bloqueio.escopo === 'SO_PAINEL'
                ? 'bloqueio_so_painel'
                : 'bloqueio_total',
        );
    }

    return { motivos, bloqueio, horario };
}

function rejeitarForaDoExpediente(
    motivos: MotivoForaDoExpediente[],
    bloqueio: Awaited<ReturnType<typeof bloqueioRepository.buscarConflito>>,
    horario: horarioFuncionamentoService.HorarioFuncionamentoConfig | null,
): void {
    if (motivos.length === 0) {
        return;
    }

    let message: string;
    let statusCode: number;
    if (motivos.includes('dia_fechado')) {
        message =
            'Barbearia funciona de segunda a sexta, das 9h às 20h, e sábado, das 8h às 17h (horário de Brasília).';
        statusCode = 422;
    } else if (motivos.includes('fora_funcionamento')) {
        message =
            'Agendamento deve estar dentro do horário de funcionamento: segunda a sexta, das 9h às 20h, e sábado, das 8h às 17h (horário de Brasília).';
        statusCode = 422;
    } else if (motivos.includes('almoco')) {
        message = `Agendamento não pode ocorrer no horário de almoço (${formatarMinutosComoHorario(horario!.almocoInicioMinutos!)} às ${formatarMinutosComoHorario(horario!.almocoFimMinutos!)}).`;
        statusCode = 422;
    } else {
        message = `Horário bloqueado pelo barbeiro: ${bloqueio?.motivo ?? 'Bloqueio administrativo'}.`;
        statusCode = 409;
    }

    throw new AppError(message, statusCode, {
        code: 'FORA_DO_EXPEDIENTE',
        motivos,
    });
}

async function validarPacoteCliente(
    pacoteClienteId: string | undefined,
    servicoId: string,
): Promise<pacoteClienteRepository.PacoteClienteComPacote | null> {
    if (!pacoteClienteId) {
        return null;
    }

    const pacoteCliente =
        await pacoteClienteRepository.buscarPorId(pacoteClienteId);

    if (!pacoteCliente) {
        throw new AppError('Pacote do cliente não encontrado.', 404);
    }

    validarPacoteClienteEncontrado(pacoteCliente, servicoId);

    return pacoteCliente;
}

function validarPacoteClienteEncontrado(
    pacoteCliente: pacoteClienteRepository.PacoteClienteComPacote,
    servicoId: string,
): void {
    if (pacoteCliente.status !== 'ATIVO') {
        throw new AppError('Pacote do cliente não está ativo.', 400);
    }

    const servicoIncluso = pacoteCliente.pacote?.servicos?.find(
        (item) => item.servicoId === servicoId,
    );
    if (!servicoIncluso) {
        throw new AppError(
            'Este serviço não está incluso no pacote selecionado.',
            400,
        );
    }

    const saldoServico = pacoteCliente.servicos.find(
        (item) => item.servicoId === servicoId,
    );
    if (!saldoServico || saldoServico.quantidadeRestante <= 0) {
        throw new AppError('Pacote do cliente está esgotado.', 400);
    }
}

async function criarComPacoteDoCatalogo(
    dados: Parameters<
        typeof agendamentoRepository.criarComNumeroNoPacoteNaTransacao
    >[1],
    pacoteId: string,
    permitirEncaixe: boolean,
): Promise<agendamentoRepository.AgendamentoComRelacoes> {
    return pacoteClienteRepository.transacionar(async (tx) => {
        await agendamentoRepository.bloquearDiasAgendaNaTransacao(tx, [
            dados.dataHoraInicio,
        ]);
        const clienteExiste =
            await clienteRepository.bloquearParaCriacaoDePacote(
                tx,
                dados.clienteId,
            );
        if (!clienteExiste) {
            throw new AppError('Cliente não encontrado.', 404);
        }

        const resolvido = await resolverPacoteDoCatalogoNaTransacao(
            tx,
            dados.clienteId,
            pacoteId,
            dados.servicoId,
            true,
        );
        if (resolvido.pacoteCliente) {
            validarPacoteClienteEncontrado(
                resolvido.pacoteCliente,
                dados.servicoId,
            );
        }

        return agendamentoRepository.criarComNumeroNoPacoteNaTransacao(
            tx,
            { ...dados, pacoteClienteId: resolvido.pacoteClienteId! },
            resolvido.pacoteClienteId!,
            dados.servicoId,
            ...(permitirEncaixe ? [true] : []),
        );
    });
}

async function resolverPacoteDoCatalogoNaTransacao(
    tx: Prisma.TransactionClient,
    clienteId: string,
    pacoteId: string,
    servicoId: string,
    criarSeAusente: boolean,
): Promise<{
    pacoteClienteId: string | null;
    pacoteCliente: pacoteClienteRepository.PacoteClienteComPacote | null;
    capacidade: number;
}> {
    const pacoteClienteAtivo =
        await pacoteClienteRepository.buscarAtivoPorClienteId(clienteId, tx);

    if (pacoteClienteAtivo) {
        if (pacoteClienteAtivo.pacoteId !== pacoteId) {
            throw new AppError(
                'Cliente já possui pacote ativo diferente do pacote selecionado.',
                409,
            );
        }
        const servicoDoPacote = pacoteClienteAtivo.pacote?.servicos?.find(
            (item) => item.servicoId === servicoId,
        );
        const saldoServico = pacoteClienteAtivo.servicos.find(
            (item) => item.servicoId === servicoId,
        );
        if (!servicoDoPacote || !saldoServico) {
            throw new AppError(
                'Este serviço não está incluso no pacote selecionado.',
                400,
            );
        }
        if (
            !Number.isInteger(servicoDoPacote.quantidadeTotal) ||
            servicoDoPacote.quantidadeTotal < 1
        ) {
            throw new AppError(
                'Quantidade do serviço no pacote deve ser maior que zero.',
                400,
            );
        }
        const ocupados = await tx.agendamento.count({
            where: {
                pacoteClienteId: pacoteClienteAtivo.id,
                servicoId,
                status: { not: StatusAgendamento.CANCELADO },
                numeroNoPacote: { not: null },
            },
        });
        return {
            pacoteClienteId: pacoteClienteAtivo.id,
            pacoteCliente: pacoteClienteAtivo,
            capacidade: Math.max(
                saldoServico.quantidadeTotal -
                    saldoServico.usosAnteriores -
                    ocupados,
                0,
            ),
        };
    }

    let pacote: Prisma.PacoteGetPayload<{ include: { servicos: true } }> | null;
    if (criarSeAusente) {
        const pacoteBloqueado =
            await pacoteRepository.bloquearParaCriacaoNaTransacao(tx, pacoteId);
        if (!pacoteBloqueado) {
            throw new AppError('Pacote não encontrado.', 404);
        }
        if (pacoteBloqueado.arquivadoEm !== null) {
            throw new AppError(
                'Pacote arquivado não pode gerar novo ciclo.',
                409,
                { code: 'PACOTE_ARQUIVADO' },
            );
        }
        pacote = await tx.pacote.findUnique({
            where: { id: pacoteId },
            include: { servicos: true },
        });
    } else {
        pacote = await tx.pacote.findUnique({
            where: { id: pacoteId },
            include: { servicos: true },
        });
        if (pacote && pacote.arquivadoEm !== null) {
            throw new AppError(
                'Pacote arquivado não pode gerar novo ciclo.',
                409,
                { code: 'PACOTE_ARQUIVADO' },
            );
        }
    }
    if (!pacote) {
        throw new AppError('Pacote não encontrado.', 404);
    }
    const servicoDoPacote = pacote.servicos.find(
        (item) => item.servicoId === servicoId,
    );
    if (!servicoDoPacote) {
        throw new AppError(
            'Este serviço não está incluso no pacote selecionado.',
            400,
        );
    }
    if (servicoDoPacote.quantidadeTotal < 1) {
        throw new AppError(
            'Quantidade do serviço no pacote deve ser maior que zero.',
            400,
        );
    }
    if (!criarSeAusente) {
        return {
            pacoteClienteId: null,
            pacoteCliente: null,
            capacidade: servicoDoPacote.quantidadeTotal,
        };
    }

    const criado = await pacoteClienteRepository.criarNaTransacao(tx, {
        clienteId,
        pacoteId,
        dataInicio: new Date(),
        servicos: pacote.servicos.map((item) => ({
            servicoId: item.servicoId,
            quantidadeTotal: item.quantidadeTotal,
            usosAnteriores: 0,
        })),
    });
    return {
        pacoteClienteId: criado.id,
        pacoteCliente: null,
        capacidade: servicoDoPacote.quantidadeTotal,
    };
}

function validarStatusPermiteVinculo(agendamento: {
    status: StatusAgendamento;
    concluido: boolean;
}): void {
    if (
        isAgendamentoConcluido(agendamento) ||
        agendamento.status === StatusAgendamento.CANCELADO
    ) {
        throw new AppError(
            'Não é possível alterar vínculo de pacote em agendamento concluído ou cancelado.',
            409,
        );
    }
}

async function validarDisponibilidadeInterna(
    dataHoraInicioStr: string,
    duracaoMinutos: number,
    permiteExtensaoFechamento: boolean,
    registroRetroativo = false,
    origem: 'PAINEL' | 'GEMINI' = 'PAINEL',
    clienteId?: string,
    permitirForaDoExpediente = false,
    ignorarAgendamentoId?: string,
    options: ValidarAntecedenciaOptions = {},
    verificarConflito = true,
): Promise<{ dataHoraInicio: Date; dataHoraFim: Date }> {
    const dataHoraInicio = converterParaData(dataHoraInicioStr);
    const dataHoraFim = adicionarMinutos(dataHoraInicio, duracaoMinutos);

    validarMesmoDiaEmBrasilia(dataHoraInicio, dataHoraFim);
    if (origem === 'GEMINI' && registroRetroativo) {
        throw new AppError(
            'Registro retroativo está disponível somente pelo painel.',
            403,
            { code: 'REGISTRO_RETROATIVO_SOMENTE_PAINEL' },
        );
    }
    if (!registroRetroativo) {
        validarAntecedenciaMinima(dataHoraInicio, options);
    } else if (dataHoraInicio.getTime() < Date.now()) {
        validarLimiteRetroativo(dataHoraInicio);
    }

    if (origem === 'GEMINI') {
        const reservas = await listarReservasDaFila(
            dataHoraInicio,
            dataHoraFim,
        );
        if (reservas.length > 0) {
            throw new AppError('Já existe um agendamento nesse horário.', 409, {
                code: 'CONFLITO_HORARIO',
            });
        }
    }

    // Capture read failures so Promise.all completes and legacy error precedence can be applied below.
    const [conflitoResult, configuracaoResult, bloqueioResult] =
        await Promise.all([
            capturarLeitura(() =>
                verificarConflito
                    ? agendamentoRepository.buscarConflito({
                          dataHoraInicio,
                          dataHoraFim,
                          ignorarAgendamentoId,
                      })
                    : Promise.resolve(null),
            ),
            capturarLeitura(() =>
                horarioFuncionamentoService.carregarConfiguracao(),
            ),
            capturarLeitura(() =>
                bloqueioRepository.buscarConflito(
                    dataHoraInicio,
                    dataHoraFim,
                    origem,
                ),
            ),
        ]);

    if (!conflitoResult.sucesso) {
        throw conflitoResult.erro;
    }
    rejeitarConflitoEncontrado(conflitoResult.valor, clienteId);
    if (!configuracaoResult.sucesso) {
        throw configuracaoResult.erro;
    }
    if (!bloqueioResult.sucesso) {
        throw bloqueioResult.erro;
    }

    const { motivos, bloqueio, horario } = coletarMotivosForaDoExpediente(
        dataHoraInicio,
        dataHoraFim,
        permiteExtensaoFechamento,
        origem,
        configuracaoResult.valor,
        bloqueioResult.valor,
    );
    const overridePermitido =
        origem === 'PAINEL' && permitirForaDoExpediente === true;
    if (!overridePermitido) {
        rejeitarForaDoExpediente(motivos, bloqueio, horario);
    }

    return { dataHoraInicio, dataHoraFim };
}

export async function validarDisponibilidade(
    dataHoraInicioStr: string,
    duracaoMinutos: number,
    permiteExtensaoFechamento: boolean,
    registroRetroativo = false,
    origem: 'PAINEL' | 'GEMINI' = 'PAINEL',
    clienteId?: string,
    permitirForaDoExpediente = false,
    ignorarAgendamentoId?: string,
    options: ValidarAntecedenciaOptions = {},
    verificarConflito = true,
): Promise<{ dataHoraInicio: Date; dataHoraFim: Date }> {
    return measureConfirmationPhase('validacao_disponibilidade', () =>
        validarDisponibilidadeInterna(
            dataHoraInicioStr,
            duracaoMinutos,
            permiteExtensaoFechamento,
            registroRetroativo,
            origem,
            clienteId,
            permitirForaDoExpediente,
            ignorarAgendamentoId,
            options,
            verificarConflito,
        ),
    );
}

function registrarFallbackVinculoAutomaticoWhatsapp(
    motivo: MotivoFallbackVinculoAutomaticoWhatsapp,
): void {
    console.info(
        JSON.stringify({
            evento: 'vinculo_automatico_whatsapp_fallback',
            motivo,
        }),
    );
}

async function obterMotivoFallbackVinculoAutomaticoWhatsapp(
    clienteId: string,
    servicoId: string,
): Promise<MotivoFallbackVinculoAutomaticoWhatsapp | null> {
    const pacoteCliente =
        await pacoteClienteRepository.buscarAtivoPorClienteId(clienteId);
    if (!pacoteCliente) {
        return MotivoFallbackVinculoAutomaticoWhatsapp.SEM_CICLO;
    }

    const saldoServico = pacoteCliente.servicos.find(
        (item) => item.servicoId === servicoId,
    );
    if (!saldoServico) {
        return MotivoFallbackVinculoAutomaticoWhatsapp.SERVICO_FORA_DO_PACOTE;
    }
    if (saldoServico.quantidadeRestante <= 0) {
        return MotivoFallbackVinculoAutomaticoWhatsapp.SEM_SALDO;
    }

    return null;
}

async function criarComVinculoAutomaticoWhatsappNaTransacao(
    tx: Prisma.TransactionClient,
    dados: Parameters<typeof agendamentoRepository.criarNaTransacao>[1],
): Promise<ResultadoCriacaoAgendamento> {
    const clienteExiste = await clienteRepository.bloquearParaCriacaoDePacote(
        tx,
        dados.clienteId,
    );
    if (!clienteExiste) {
        throw new AppError('Cliente não encontrado.', 404);
    }

    const pacoteCliente = await pacoteClienteRepository.buscarAtivoPorClienteId(
        dados.clienteId,
        tx,
    );
    if (!pacoteCliente) {
        registrarFallbackVinculoAutomaticoWhatsapp(
            MotivoFallbackVinculoAutomaticoWhatsapp.SEM_CICLO,
        );
        return {
            agendamento: await agendamentoRepository.criarNaTransacao(tx, {
                ...dados,
                pacoteClienteId: null,
                numeroNoPacote: null,
            }),
        };
    }

    const saldoServico = pacoteCliente.servicos.find(
        (item) => item.servicoId === dados.servicoId,
    );
    if (!saldoServico) {
        registrarFallbackVinculoAutomaticoWhatsapp(
            MotivoFallbackVinculoAutomaticoWhatsapp.SERVICO_FORA_DO_PACOTE,
        );
        return {
            agendamento: await agendamentoRepository.criarNaTransacao(tx, {
                ...dados,
                pacoteClienteId: null,
                numeroNoPacote: null,
            }),
        };
    }

    if (saldoServico.quantidadeRestante <= 0) {
        registrarFallbackVinculoAutomaticoWhatsapp(
            MotivoFallbackVinculoAutomaticoWhatsapp.SEM_SALDO,
        );
        return {
            agendamento: await agendamentoRepository.criarNaTransacao(tx, {
                ...dados,
                pacoteClienteId: null,
                numeroNoPacote: null,
            }),
        };
    }

    const numero =
        await agendamentoRepository.reservarNumeroNoPacoteOportunistaNaTransacao(
            tx,
            pacoteCliente.id,
            dados.servicoId,
        );
    if (numero === null) {
        registrarFallbackVinculoAutomaticoWhatsapp(
            MotivoFallbackVinculoAutomaticoWhatsapp.SEM_NUMERO_LIVRE,
        );
        return {
            agendamento: await agendamentoRepository.criarNaTransacao(tx, {
                ...dados,
                pacoteClienteId: null,
                numeroNoPacote: null,
            }),
        };
    }

    return {
        agendamento: await agendamentoRepository.criarNaTransacao(tx, {
            ...dados,
            pacoteClienteId: pacoteCliente.id,
            numeroNoPacote: numero,
        }),
        pacote: { numero, total: saldoServico.quantidadeTotal },
    };
}

async function criarComResultadoInterno(
    data: CriarAgendamentoData,
    options: ValidarAntecedenciaOptions = {},
): Promise<ResultadoCriacaoAgendamento> {
    try {
        if (
            data.origem === 'GEMINI' &&
            Object.prototype.hasOwnProperty.call(data, 'registroRetroativo')
        ) {
            throw new AppError(
                'Gemini não pode solicitar registro retroativo.',
                403,
                { code: 'REGISTRO_RETROATIVO_SOMENTE_PAINEL' },
            );
        }
        if (data.registroRetroativo === true && data.pacoteId) {
            throw new AppError(
                'Registro retroativo não pode vender pacote do catálogo.',
                422,
                { code: 'RETROATIVO_NAO_PERMITE_VENDA_PACOTE' },
            );
        }
        if (data.pacoteId && data.pacoteClienteId) {
            throw new AppError(
                'Informe pacoteId ou pacoteClienteId, não ambos.',
                400,
            );
        }
        if (data.pacoteId && data.origem !== 'PAINEL') {
            throw new AppError(
                'Somente o painel pode criar agendamento com pacote do catálogo.',
                403,
            );
        }
        if (data.origem === 'GEMINI' && data.pacoteClienteId) {
            throw new AppError(
                'Gemini não pode vincular pacote a agendamento.',
                403,
            );
        }

        const { servico } = await carregarDependencias(
            data.clienteId,
            data.servicoId,
        );
        await validarPacoteCliente(data.pacoteClienteId, data.servicoId);
        const adicional = await carregarAdicional(
            servico,
            data.servicoAdicionalId,
        );
        const permitirEncaixe =
            data.origem === 'PAINEL' &&
            'permitirEncaixe' in data &&
            data.permitirEncaixe === true;
        const { dataHoraInicio, dataHoraFim } = await validarDisponibilidade(
            data.dataHoraInicio,
            servico.duracaoMinutos,
            servico.permiteExtensaoFechamento,
            data.registroRetroativo,
            data.origem,
            undefined,
            data.permitirForaDoExpediente,
            undefined,
            options,
            !permitirEncaixe,
        );

        const dados = {
            clienteId: data.clienteId,
            servicoId: data.servicoId,
            origem: origemParaPersistencia(data.origem ?? 'PAINEL'),
            precoUnitario: somarPrecos(servico.preco, adicional),
            ...(adicional ? { servicoAdicionalId: adicional.id } : {}),
            pacoteClienteId: data.pacoteClienteId ?? null,
            dataHoraInicio,
            dataHoraFim,
            status: StatusAgendamento.AGENDADO,
        };

        const resultado = await measureConfirmationPhase(
            'criacao_transacao',
            async () =>
                data.pacoteId
                    ? {
                          agendamento: await criarComPacoteDoCatalogo(
                              dados,
                              data.pacoteId,
                              permitirEncaixe,
                          ),
                      }
                    : data.pacoteClienteId
                      ? {
                            agendamento:
                                data.registroRetroativo === true &&
                                dataHoraFim.getTime() <= Date.now()
                                    ? await agendamentoRepository.criarEConcluirRetroativoComPacote(
                                          dados,
                                          data.pacoteClienteId,
                                          data.servicoId,
                                          ...(permitirEncaixe ? [true] : []),
                                      )
                                    : await agendamentoRepository.criarComNumeroNoPacote(
                                          dados,
                                          data.pacoteClienteId,
                                          data.servicoId,
                                          ...(permitirEncaixe ? [true] : []),
                                      ),
                        }
                      : data.origem === 'GEMINI' &&
                          getVinculoAutomaticoWhatsappEnabled()
                        ? await (async () => {
                              const motivoFallback =
                                  await measureConfirmationPhase(
                                      'pre_check_pacote',
                                      () =>
                                          obterMotivoFallbackVinculoAutomaticoWhatsapp(
                                              dados.clienteId,
                                              dados.servicoId,
                                          ),
                                  );
                              if (motivoFallback) {
                                  registrarFallbackVinculoAutomaticoWhatsapp(
                                      motivoFallback,
                                  );
                                  return {
                                      agendamento:
                                          await agendamentoRepository.criar(
                                              dados,
                                          ),
                                  };
                              }

                              return pacoteClienteRepository.transacionar(
                                  async (tx) => {
                                      await measureConfirmationPhase(
                                          'lock_dia',
                                          () =>
                                              agendamentoRepository.bloquearDiasAgendaNaTransacao(
                                                  tx,
                                                  [dataHoraInicio],
                                              ),
                                      );
                                      const encaixe =
                                          await measureConfirmationPhase(
                                              'sobreposicao',
                                              () =>
                                                  agendamentoRepository.validarSobreposicaoNaTransacao(
                                                      tx,
                                                      {
                                                          dataHoraInicio,
                                                          dataHoraFim,
                                                          clienteId:
                                                              data.clienteId,
                                                      },
                                                  ),
                                          );
                                      return criarComVinculoAutomaticoWhatsappNaTransacao(
                                          tx,
                                          {
                                              ...dados,
                                              encaixe,
                                          },
                                      );
                                  },
                              );
                          })()
                        : {
                              agendamento: permitirEncaixe
                                  ? await agendamentoRepository.criar(
                                        dados,
                                        true,
                                    )
                                  : await agendamentoRepository.criar(dados),
                          },
        );
        notificarSnapshotAutoConclusao(
            resultado.agendamento,
            resultado.agendamento.pacoteClienteId
                ? StatusPacoteCliente.ATIVO
                : null,
        );
        await measureConfirmationPhase('outbox', () =>
            enfileirarSemFalhar([resultado.agendamento.id]),
        );
        return resultado;
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao criar agendamento.', 500);
    }
}

export async function criarComResultado(
    data: CriarAgendamentoData,
    options: ValidarAntecedenciaOptions = {},
): Promise<ResultadoCriacaoAgendamento> {
    return criarComResultadoInterno(data, options);
}

export async function criar(
    data: CriarAgendamentoData,
    options: ValidarAntecedenciaOptions = {},
): Promise<agendamentoRepository.AgendamentoComRelacoes> {
    const resultado = await criarComResultadoInterno(data, options);
    return resultado.agendamento;
}

export async function simularLote(data: LoteAgendamentoData) {
    try {
        validarContratoLote(data);
        const { servico } = await carregarDependencias(
            data.clienteId,
            data.servicoId,
        );
        const pacoteCliente = await validarPacoteCliente(
            data.pacoteClienteId,
            data.servicoId,
        );

        return pacoteClienteRepository.transacionar(async (tx) => {
            await agendamentoRepository.bloquearDiasAgendaNaTransacao(
                tx,
                data.slots.map((slot) =>
                    converterParaData(montarDataHoraInicio(slot)),
                ),
            );

            const disponiveis: SlotLote[] = [];
            const conflitos: (SlotLote & { motivo: string })[] = [];
            const aceitos: { inicio: Date; fim: Date }[] = [];
            const saldoServico = data.pacoteClienteId
                ? pacoteCliente?.servicos.find(
                      (item) => item.servicoId === data.servicoId,
                  )
                : null;
            let capacidadeCatalogo: number | null = null;
            if (data.pacoteId) {
                const resolvido = await resolverPacoteDoCatalogoNaTransacao(
                    tx,
                    data.clienteId,
                    data.pacoteId,
                    data.servicoId,
                    false,
                );
                capacidadeCatalogo = resolvido.capacidade;
            }
            let vagasDePacote =
                capacidadeCatalogo !== null
                    ? capacidadeCatalogo
                    : saldoServico
                      ? saldoServico.quantidadeTotal -
                        (saldoServico.usosAnteriores ?? 0) -
                        (await tx.agendamento.count({
                            where: {
                                pacoteClienteId: data.pacoteClienteId,
                                servicoId: data.servicoId,
                                status: { not: StatusAgendamento.CANCELADO },
                            },
                        }))
                      : Number.POSITIVE_INFINITY;

            for (const slot of data.slots) {
                try {
                    const { dataHoraInicio, dataHoraFim } =
                        await validarDisponibilidade(
                            montarDataHoraInicio(slot),
                            servico.duracaoMinutos,
                            servico.permiteExtensaoFechamento,
                            false,
                            data.origem,
                            undefined,
                            false,
                            undefined,
                            {},
                            false,
                        );
                    await agendamentoRepository.validarSobreposicaoNaTransacao(
                        tx,
                        {
                            dataHoraInicio,
                            dataHoraFim,
                            clienteId: data.clienteId,
                            intervalosAdicionais: aceitos,
                        },
                    );
                    if (vagasDePacote > 0) {
                        disponiveis.push(slot);
                        aceitos.push({
                            inicio: dataHoraInicio,
                            fim: dataHoraFim,
                        });
                        vagasDePacote -= 1;
                    } else {
                        conflitos.push({
                            ...slot,
                            motivo: `Todos os ${capacidadeCatalogo ?? Math.max((saldoServico?.quantidadeTotal ?? 0) - (saldoServico?.usosAnteriores ?? 0), 0)} usos restantes deste serviço no pacote já estão agendados ou concluídos.`,
                        });
                    }
                } catch (error) {
                    const motivo =
                        error instanceof AppError
                            ? error.message
                            : 'Erro ao validar disponibilidade do horário.';
                    conflitos.push({ ...slot, motivo });
                }
            }

            return { disponiveis, conflitos };
        });
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao simular lote de agendamentos.', 500);
    }
}

export async function criarLote(data: LoteAgendamentoData) {
    try {
        validarContratoLote(data);
        if (data.pacoteId) {
            const resultado = await criarLoteComPacoteDoCatalogo(data);
            for (const agendamento of resultado.autoConclusaoSnapshots) {
                notificarSnapshotAutoConclusao(
                    agendamento,
                    StatusPacoteCliente.ATIVO,
                );
            }
            await enfileirarSemFalhar(
                resultado.criados.map(({ agendamentoId }) => agendamentoId),
            );
            const { autoConclusaoSnapshots: _snapshots, ...resposta } =
                resultado;
            return resposta;
        }

        const { servico } = await carregarDependencias(
            data.clienteId,
            data.servicoId,
        );
        await validarPacoteCliente(data.pacoteClienteId, data.servicoId);

        const lote = await loteAgendamentoRepository.criar({
            clienteId: data.clienteId,
            servicoId: data.servicoId,
            pacoteClienteId: data.pacoteClienteId ?? null,
        });

        const criados: {
            agendamentoId: string;
            data: string;
            horario: string;
        }[] = [];
        const falhados: (SlotLote & { motivo: string })[] = [];

        // Sequencial e não-atômico: cada slot é validado e inserido isoladamente,
        // para que um conflito em um item não reverta os demais já inseridos.
        for (const slot of data.slots) {
            try {
                const { dataHoraInicio, dataHoraFim } =
                    await validarDisponibilidade(
                        montarDataHoraInicio(slot),
                        servico.duracaoMinutos,
                        servico.permiteExtensaoFechamento,
                        false,
                        data.origem,
                    );

                const dados = {
                    clienteId: data.clienteId,
                    servicoId: data.servicoId,
                    origem: origemParaPersistencia(data.origem ?? 'PAINEL'),
                    precoUnitario: servico.preco,
                    pacoteClienteId: data.pacoteClienteId ?? null,
                    loteId: lote.id,
                    dataHoraInicio,
                    dataHoraFim,
                    status: StatusAgendamento.AGENDADO,
                };
                const agendamento = data.pacoteClienteId
                    ? await agendamentoRepository.criarComNumeroNoPacote(
                          dados,
                          data.pacoteClienteId,
                          data.servicoId,
                      )
                    : await agendamentoRepository.criar(dados);
                notificarSnapshotAutoConclusao(
                    agendamento,
                    agendamento.pacoteClienteId
                        ? StatusPacoteCliente.ATIVO
                        : null,
                );

                criados.push({
                    agendamentoId: agendamento.id,
                    data: slot.data,
                    horario: slot.horario,
                });
            } catch (error) {
                const motivo =
                    error instanceof AppError
                        ? error.message
                        : 'Erro ao criar agendamento.';
                falhados.push({ ...slot, motivo });
            }
        }

        await enfileirarSemFalhar(
            criados.map(({ agendamentoId }) => agendamentoId),
        );
        return { loteId: lote.id, criados, falhados };
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao criar lote de agendamentos.', 500);
    }
}

function validarContratoLote(data: LoteAgendamentoData): void {
    if (data.pacoteId && data.pacoteClienteId) {
        throw new AppError(
            'Informe pacoteId ou pacoteClienteId, não ambos.',
            400,
        );
    }
    if (data.pacoteId && data.origem !== 'PAINEL') {
        throw new AppError(
            'Somente o painel pode criar agendamento com pacote do catálogo.',
            403,
        );
    }
    if (data.pacoteId && data.slots.length > 20) {
        throw new AppError(
            'Lotes com pacote do catálogo aceitam no máximo 20 horários.',
            400,
        );
    }
}

interface ValidacaoLoteTransacional {
    tx: Prisma.TransactionClient;
    clienteId: string;
    horarios: horarioFuncionamentoService.HorarioFuncionamentoConfig[];
    bloqueios: Awaited<ReturnType<typeof bloqueioRepository.listarTodos>>;
}

async function validarDisponibilidadeNoLote(
    slot: SlotLote,
    servico: { duracaoMinutos: number; permiteExtensaoFechamento: boolean },
    contexto: ValidacaoLoteTransacional,
): Promise<{ dataHoraInicio: Date; dataHoraFim: Date }> {
    const dataHoraInicio = converterParaData(montarDataHoraInicio(slot));
    const dataHoraFim = adicionarMinutos(
        dataHoraInicio,
        servico.duracaoMinutos,
    );
    validarAntecedenciaMinima(dataHoraInicio);
    const horario = await validarHorarioFuncionamento(
        dataHoraInicio,
        dataHoraFim,
        servico.permiteExtensaoFechamento,
        contexto.horarios,
    );
    validarNaoInterceptaAlmoco(dataHoraInicio, dataHoraFim, horario);

    const bloqueio = bloqueioRepository.buscarConflitoEmLista(
        contexto.bloqueios,
        dataHoraInicio,
        dataHoraFim,
        'PAINEL',
    );
    if (bloqueio) {
        throw new AppError(
            `Horário bloqueado pelo barbeiro: ${bloqueio.motivo}.`,
            409,
        );
    }

    await agendamentoRepository.validarSobreposicaoNaTransacao(contexto.tx, {
        dataHoraInicio,
        dataHoraFim,
        clienteId: contexto.clienteId,
    });

    return { dataHoraInicio, dataHoraFim };
}

function motivoFalhaLote(
    error: unknown,
):
    | 'conflito_horario'
    | 'fora_funcionamento'
    | 'bloqueio'
    | 'capacidade_pacote' {
    if (!(error instanceof AppError)) {
        return agendamentoRepository.isViolacaoDeSobreposicao(error)
            ? 'conflito_horario'
            : 'conflito_horario';
    }
    if (error.message.startsWith('Horário bloqueado')) {
        return 'bloqueio';
    }
    if (/pacote|usos restantes/i.test(error.message)) {
        return 'capacidade_pacote';
    }
    if (error.statusCode === 422) {
        return 'fora_funcionamento';
    }
    return 'conflito_horario';
}

async function criarLoteComPacoteDoCatalogo(data: LoteAgendamentoData) {
    const origem = origemParaPersistencia(data.origem ?? 'PAINEL');

    try {
        return await pacoteClienteRepository.transacionar(
            async (tx) => {
                await agendamentoRepository.bloquearDiasAgendaNaTransacao(
                    tx,
                    data.slots.map((slot) =>
                        converterParaData(montarDataHoraInicio(slot)),
                    ),
                );
                const clienteExiste =
                    await clienteRepository.bloquearParaCriacaoDePacote(
                        tx,
                        data.clienteId,
                    );
                if (!clienteExiste) {
                    throw new AppError('Cliente não encontrado.', 404);
                }

                const servico = await tx.servico.findUnique({
                    where: { id: data.servicoId },
                });
                if (!servico) {
                    throw new AppError('Serviço não encontrado.', 404);
                }

                const resolvido = await resolverPacoteDoCatalogoNaTransacao(
                    tx,
                    data.clienteId,
                    data.pacoteId!,
                    data.servicoId,
                    true,
                );
                if (data.slots.length > resolvido.capacidade) {
                    throw new AppError(
                        `A quantidade de horários excede a capacidade restante do pacote (${resolvido.capacidade}).`,
                        400,
                    );
                }

                const lote = await loteAgendamentoRepository.criar(
                    {
                        clienteId: data.clienteId,
                        servicoId: data.servicoId,
                        pacoteClienteId: resolvido.pacoteClienteId,
                    },
                    tx,
                );
                const horarios =
                    await horarioFuncionamentoService.carregarConfiguracaoNaTransacao(
                        tx,
                    );
                const bloqueios = await bloqueioRepository.listarTodos(
                    undefined,
                    tx,
                );
                const criados: {
                    agendamentoId: string;
                    data: string;
                    horario: string;
                }[] = [];
                const autoConclusaoSnapshots: SnapshotAutoConclusao[] = [];

                for (const slot of data.slots) {
                    try {
                        const { dataHoraInicio, dataHoraFim } =
                            await validarDisponibilidadeNoLote(slot, servico, {
                                tx,
                                clienteId: data.clienteId,
                                horarios,
                                bloqueios,
                            });
                        const agendamento =
                            await agendamentoRepository.criarComNumeroNoPacoteNaTransacao(
                                tx,
                                {
                                    clienteId: data.clienteId,
                                    servicoId: data.servicoId,
                                    origem,
                                    precoUnitario: servico.preco,
                                    pacoteClienteId: resolvido.pacoteClienteId,
                                    loteId: lote.id,
                                    dataHoraInicio,
                                    dataHoraFim,
                                    status: StatusAgendamento.AGENDADO,
                                },
                                resolvido.pacoteClienteId!,
                                data.servicoId,
                            );
                        criados.push({
                            agendamentoId: agendamento.id,
                            data: slot.data,
                            horario: slot.horario,
                        });
                        autoConclusaoSnapshots.push(agendamento);
                    } catch (error) {
                        if (
                            !(error instanceof AppError) &&
                            !agendamentoRepository.isViolacaoDeSobreposicao(
                                error,
                            )
                        ) {
                            throw error;
                        }
                        throw new AppError(
                            error instanceof Error
                                ? error.message
                                : 'Erro ao validar disponibilidade do horário.',
                            409,
                            {
                                ...(error instanceof AppError
                                    ? error.details
                                    : { code: 'CONFLITO_HORARIO' }),
                                slot,
                                motivo: motivoFalhaLote(error),
                            },
                        );
                    }
                }

                return {
                    loteId: lote.id,
                    criados,
                    falhados: [],
                    pacoteClienteId: resolvido.pacoteClienteId,
                    autoConclusaoSnapshots,
                };
            },
            { timeout: 10_000 },
        );
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }
        console.error('Falha ao criar lote com pacote do catálogo:', error);
        throw new AppError('Erro ao criar lote de agendamentos.', 500);
    }
}

export async function listarTodos() {
    try {
        return await agendamentoRepository.listarTodos();
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao listar agendamentos.', 500);
    }
}

export async function listarComFiltros(filtros: FiltrosListagemAgendamentos) {
    try {
        return await agendamentoRepository.listarComFiltros(filtros);
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao listar agendamentos.', 500);
    }
}

export async function buscarPorId(id: string) {
    try {
        const agendamento = await agendamentoRepository.buscarPorId(id);

        if (!agendamento) {
            throw new AppError('Agendamento não encontrado.', 404);
        }

        return agendamento;
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao buscar agendamento.', 500);
    }
}

export async function atualizar(id: string, data: AtualizarAgendamentoData) {
    try {
        const agendamentoExistente =
            await agendamentoRepository.buscarPorId(id);

        if (!agendamentoExistente) {
            throw new AppError('Agendamento não encontrado.', 404);
        }

        if (data.pacoteId) {
            return await atualizarComPacoteDoCatalogo(
                id,
                { ...data, pacoteId: data.pacoteId },
                agendamentoExistente,
            );
        }

        if (
            data.status === StatusAgendamento.CANCELADO &&
            ehConclusaoAutomaticaEstornavel(agendamentoExistente, new Date())
        ) {
            return cancelar(id, data.notificarCliente === true);
        }

        if (
            data.status === StatusAgendamento.CANCELADO &&
            isAgendamentoConcluido(agendamentoExistente)
        ) {
            throw new AppError(
                'Agendamento concluído não pode ser cancelado.',
                409,
            );
        }

        if (
            data.status === StatusAgendamento.CONCLUIDO &&
            agendamentoExistente.status !== StatusAgendamento.CONCLUIDO
        ) {
            throw new AppError(
                'Para concluir um agendamento use a conclusão de pacote.',
                409,
            );
        }

        const { servico } = await carregarDependencias(
            data.clienteId,
            data.servicoId,
        );
        const dataHoraInicio = converterParaData(data.dataHoraInicio);
        const dataHoraFim = adicionarMinutos(
            dataHoraInicio,
            servico.duracaoMinutos,
        );
        const dataHoraMudou =
            agendamentoExistente.dataHoraInicio.getTime() !==
            dataHoraInicio.getTime();
        const servicoMudou = agendamentoExistente.servicoId !== data.servicoId;
        const duracaoExistente =
            agendamentoExistente.dataHoraFim.getTime() -
            agendamentoExistente.dataHoraInicio.getTime();
        const duracaoMudou =
            duracaoExistente !== servico.duracaoMinutos * 60 * 1000;
        const extensaoMudou =
            agendamentoExistente.servico.permiteExtensaoFechamento !==
            servico.permiteExtensaoFechamento;
        const regrasDeHorarioMudaram =
            dataHoraMudou ||
            duracaoMudou ||
            extensaoMudou ||
            (data.origem === 'PAINEL' && servicoMudou);
        const recalcularEncaixe = dataHoraMudou || servicoMudou || duracaoMudou;
        const permitirEncaixe =
            data.origem === 'PAINEL' && data.permitirEncaixe === true;
        const politicaAntecedencia =
            data.origem !== 'PAINEL'
                ? 'PADRAO'
                : dataHoraMudou
                  ? 'APENAS_FUTURO'
                  : 'IGNORAR';

        if (regrasDeHorarioMudaram) {
            const horarioValidado = await validarDisponibilidade(
                data.dataHoraInicio,
                servico.duracaoMinutos,
                servico.permiteExtensaoFechamento,
                false,
                data.origem,
                undefined,
                data.permitirForaDoExpediente,
                id,
                { politicaAntecedencia },
                !permitirEncaixe,
            );
            dataHoraFim.setTime(horarioValidado.dataHoraFim.getTime());
        }

        if (
            agendamentoExistente.pacoteClienteId &&
            data.status !== StatusAgendamento.CANCELADO &&
            (servicoMudou ||
                agendamentoExistente.status === StatusAgendamento.CANCELADO)
        ) {
            await validarPacoteCliente(
                agendamentoExistente.pacoteClienteId,
                data.servicoId,
            );
        }

        const edicaoAdicional = await resolverAdicionalNaEdicao(
            agendamentoExistente,
            data,
            servico,
            servicoMudou,
        );
        const dados: Parameters<
            typeof agendamentoRepository.atualizarNaTransacao
        >[2] = {
            clienteId: data.clienteId,
            servicoId: data.servicoId,
            ...edicaoAdicional.dados,
            dataHoraInicio,
            dataHoraFim,
            status: data.status,
        };
        const agendamentoAtualizado =
            await pacoteClienteRepository.transacionar(async (tx) => {
                const encaixe =
                    await agendamentoRepository.prepararEncaixeDaAtualizacaoNaTransacao(
                        tx,
                        id,
                        dados,
                        { recalcular: recalcularEncaixe, permitirEncaixe },
                    );
                const dadosComEncaixe = { ...dados, encaixe };
                return agendamentoExistente.pacoteClienteId
                    ? agendamentoRepository.atualizarComNumeroNoPacoteNaTransacao(
                          tx,
                          id,
                          dadosComEncaixe,
                          agendamentoExistente.pacoteClienteId,
                          agendamentoExistente.servicoId,
                          agendamentoExistente.numeroNoPacote ?? null,
                          agendamentoExistente.status,
                      )
                    : agendamentoRepository.atualizarNaTransacao(
                          tx,
                          id,
                          dadosComEncaixe,
                      );
            });

        notificarSnapshotAutoConclusao(agendamentoAtualizado);

        await enfileirarSemFalhar([agendamentoAtualizado.id]);

        if (
            (dataHoraMudou ||
                servicoMudou ||
                edicaoAdicional.adicionalMudou) &&
            data.notificarCliente === true
        ) {
            try {
                await enviarMensagemRemarcacao(
                    agendamentoAtualizado.cliente.telefone,
                    agendamentoAtualizado.cliente.nome,
                    nomeDoAtendimento(
                        agendamentoAtualizado.servico,
                        agendamentoAtualizado.servicoAdicional,
                    ),
                    agendamentoAtualizado.dataHoraInicio,
                );
            } catch (error) {
                console.error(
                    '[AGENDAMENTO SERVICE] Falha ao enviar mensagem de remarcação no WhatsApp',
                );
            }
        }

        return agendamentoAtualizado;
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao atualizar agendamento.', 500);
    }
}

async function atualizarComPacoteDoCatalogo(
    id: string,
    data: AtualizarAgendamentoData & { pacoteId: string },
    agendamentoExistente: agendamentoRepository.AgendamentoComRelacoes,
): Promise<agendamentoRepository.AgendamentoComRelacoes> {
    validarStatusPermiteVinculo(agendamentoExistente);
    validarStatusPermiteVinculo({
        status: data.status,
        concluido: false,
    });

    if (agendamentoExistente.pacoteClienteId) {
        throw new AppError(
            'Desvincule o pacote atual antes de vender um pacote do catálogo.',
            409,
        );
    }
    if (agendamentoExistente.clienteId !== data.clienteId) {
        throw new AppError(
            'Não é possível trocar o cliente ao vender um pacote do catálogo.',
            400,
        );
    }

    const { servico } = await carregarDependencias(
        data.clienteId,
        data.servicoId,
    );
    const dataHoraInicio = converterParaData(data.dataHoraInicio);
    const dataHoraFim = adicionarMinutos(
        dataHoraInicio,
        servico.duracaoMinutos,
    );
    const dataHoraMudou =
        agendamentoExistente.dataHoraInicio.getTime() !==
        dataHoraInicio.getTime();
    const servicoMudou = agendamentoExistente.servicoId !== data.servicoId;
    const duracaoExistente =
        agendamentoExistente.dataHoraFim.getTime() -
        agendamentoExistente.dataHoraInicio.getTime();
    const duracaoMudou =
        duracaoExistente !== servico.duracaoMinutos * 60 * 1000;
    const extensaoMudou =
        agendamentoExistente.servico.permiteExtensaoFechamento !==
        servico.permiteExtensaoFechamento;
    const regrasDeHorarioMudaram =
        dataHoraMudou || duracaoMudou || extensaoMudou;
    const recalcularEncaixe = dataHoraMudou || servicoMudou || duracaoMudou;
    const permitirEncaixe =
        data.origem === 'PAINEL' && data.permitirEncaixe === true;

    if (regrasDeHorarioMudaram) {
        const horarioValidado = await validarDisponibilidade(
            data.dataHoraInicio,
            servico.duracaoMinutos,
            servico.permiteExtensaoFechamento,
            dataHoraInicio.getTime() <= Date.now(),
            data.origem,
            undefined,
            data.permitirForaDoExpediente,
            id,
            {},
            !permitirEncaixe,
        );
        dataHoraFim.setTime(horarioValidado.dataHoraFim.getTime());
    }

    const edicaoAdicional = await resolverAdicionalNaEdicao(
        agendamentoExistente,
        data,
        servico,
        servicoMudou,
    );
    const dados: Parameters<
        typeof agendamentoRepository.atualizarNaTransacao
    >[2] = {
        clienteId: data.clienteId,
        servicoId: data.servicoId,
        ...edicaoAdicional.dados,
        dataHoraInicio,
        dataHoraFim,
        status: data.status,
    };

    const atualizado = await pacoteClienteRepository.transacionar(
        async (tx) => {
            const encaixe =
                await agendamentoRepository.prepararEncaixeDaAtualizacaoNaTransacao(
                    tx,
                    id,
                    dados,
                    { recalcular: recalcularEncaixe, permitirEncaixe },
                );
            return agendamentoRepository.atualizarComPacoteDoCatalogoNaTransacao(
                tx,
                id,
                { ...dados, encaixe },
                async (txAtual, atual) => {
                    validarStatusPermiteVinculo(atual);
                    if (atual.pacoteClienteId) {
                        throw new AppError(
                            'Desvincule o pacote atual antes de vender um pacote do catálogo.',
                            409,
                        );
                    }
                    if (atual.clienteId !== data.clienteId) {
                        throw new AppError(
                            'Não é possível trocar o cliente ao vender um pacote do catálogo.',
                            400,
                        );
                    }

                    const resolvido = await resolverPacoteDoCatalogoNaTransacao(
                        txAtual,
                        atual.clienteId,
                        data.pacoteId,
                        data.servicoId,
                        true,
                    );
                    if (resolvido.pacoteCliente) {
                        validarPacoteClienteEncontrado(
                            resolvido.pacoteCliente,
                            data.servicoId,
                        );
                    }
                    if (!resolvido.pacoteClienteId) {
                        throw new AppError(
                            'Não foi possível resolver o pacote do cliente.',
                            500,
                        );
                    }
                    return resolvido.pacoteClienteId;
                },
            );
        },
    );

    await enfileirarSemFalhar([atualizado.id]);
    notificarSnapshotAutoConclusao(atualizado, StatusPacoteCliente.ATIVO);

    if (
        (dataHoraMudou || servicoMudou || edicaoAdicional.adicionalMudou) &&
        data.notificarCliente === true
    ) {
        try {
            await enviarMensagemRemarcacao(
                atualizado.cliente.telefone,
                atualizado.cliente.nome,
                nomeDoAtendimento(
                    atualizado.servico,
                    atualizado.servicoAdicional,
                ),
                atualizado.dataHoraInicio,
            );
        } catch {
            console.error(
                '[AGENDAMENTO SERVICE] Falha ao enviar mensagem de remarcação no WhatsApp',
            );
        }
    }

    return atualizado;
}

export async function cancelar(
    id: string,
    notificarCliente = false,
    aplicarParaLote = false,
) {
    try {
        const agendamento = await agendamentoRepository.buscarPorId(id);

        if (!agendamento) {
            throw new AppError('Agendamento não encontrado.', 404);
        }

        let agendamentoCancelado: agendamentoRepository.AgendamentoComRelacoes;
        let pacoteRestauradoId: string | undefined;
        if (isAgendamentoConcluido(agendamento)) {
            if (!ehConclusaoAutomaticaEstornavel(agendamento, new Date())) {
                throw new AppError(
                    'Agendamento concluído não pode ser cancelado.',
                    409,
                );
            }
            const config = getAutoConclusaoConfig();
            agendamentoCancelado =
                await agendamentoRepository.estornarConclusaoAutomatica(
                    id,
                    new Date(),
                    config.janelaEstornoHoras,
                );
            pacoteRestauradoId = agendamento.pacoteClienteId ?? undefined;
        } else {
            agendamentoCancelado = await agendamentoRepository.cancelar(id);
        }

        if (notificarCliente) {
            try {
                await enviarMensagemCancelamento(
                    agendamentoCancelado.cliente.telefone,
                    agendamentoCancelado.cliente.nome,
                    nomeDoAtendimento(
                        agendamentoCancelado.servico,
                        agendamentoCancelado.servicoAdicional,
                    ),
                    agendamentoCancelado.dataHoraInicio,
                );
            } catch (error) {
                console.error(
                    '[AGENDAMENTO SERVICE] Falha ao enviar mensagem de cancelamento no WhatsApp',
                );
            }
        }

        const agendamentosAfetados = agendamento.loteId
            ? await propagarStatusParaLote(
                  agendamento.loteId,
                  id,
                  aplicarParaLote,
                  (siblingId) => agendamentoRepository.cancelar(siblingId),
              )
            : [];

        notificarAutoConclusao({
            tipo: 'agendamento-removido',
            agendamentoId: agendamentoCancelado.id,
        });
        for (const agendamentoId of agendamentosAfetados) {
            notificarAutoConclusao({
                tipo: 'agendamento-removido',
                agendamentoId,
            });
        }
        if (pacoteRestauradoId) {
            notificarPacoteAutoConclusao(
                pacoteRestauradoId,
                StatusPacoteCliente.ATIVO,
            );
        }

        await enfileirarSemFalhar([
            agendamentoCancelado.id,
            ...agendamentosAfetados,
        ]);

        return { ...agendamentoCancelado, agendamentosAfetados };
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao cancelar agendamento.', 500);
    }
}

async function propagarStatusParaLote(
    loteId: string,
    idOrigem: string,
    aplicarParaLote: boolean,
    aplicar: (siblingId: string) => Promise<unknown>,
    dataHoraFimAte?: Date,
): Promise<string[]> {
    if (!aplicarParaLote) {
        return [];
    }

    const siblings = dataHoraFimAte
        ? await agendamentoRepository.listarSiblingsEditaveisDoLote(
              loteId,
              idOrigem,
              dataHoraFimAte,
          )
        : await agendamentoRepository.listarSiblingsEditaveisDoLote(
              loteId,
              idOrigem,
          );

    const afetados: string[] = [];
    for (const sibling of siblings) {
        try {
            await aplicar(sibling.id);
            afetados.push(sibling.id);
        } catch (error) {
            console.error(
                '[AGENDAMENTO SERVICE] Falha ao propagar status para agendamento do lote',
                sibling.id,
                error,
            );
        }
    }

    return afetados;
}

async function concluirInterno(id: string, agora = new Date()) {
    const agendamento = await agendamentoRepository.buscarPorId(id);

    if (!agendamento) {
        throw new AppError('Agendamento não encontrado.', 404);
    }

    if (agendamento.status === StatusAgendamento.CANCELADO) {
        throw new AppError(
            'Agendamento cancelado não pode ser concluído.',
            409,
        );
    }

    if (agendamento.concluido) {
        throw new AppError('Agendamento já está concluído.', 409);
    }

    if (!agendamento.pacoteClienteId) {
        throw new AppError('Agendamento não vinculado a pacote.', 400);
    }

    const pacoteCliente = await pacoteClienteRepository.buscarPorId(
        agendamento.pacoteClienteId,
    );
    if (!pacoteCliente || pacoteCliente.status !== 'ATIVO') {
        throw new AppError(
            'Não é possível concluir: pacote do cliente não está ativo.',
            409,
        );
    }

    const resultado = await agendamentoRepository.concluirComPacote(
        id,
        agendamento.pacoteClienteId,
        agendamento.servicoId,
        OrigemConclusaoAgendamento.MANUAL,
        agora,
    );

    switch (resultado.estado) {
        case 'CONCLUIDO':
            notificarAutoConclusao({
                tipo: 'agendamento-removido',
                agendamentoId: id,
            });
            notificarPacoteAutoConclusao(
                agendamento.pacoteClienteId,
                resultado.pacoteCliente.status,
            );
            break;
        case 'IGNORADO':
            throw new AppError('Agendamento já está concluído.', 409);
        case 'SALDO_ESGOTADO':
            throw new AppError('Pacote do cliente está esgotado.', 400);
        default: {
            const estadoInvalido: never = resultado.estado;
            throw new AppError(
                `Estado de conclusão inválido retornado pelo repository: ${String(estadoInvalido)}.`,
                500,
            );
        }
    }

    return { agendamento, resultado };
}

function ehConclusaoAutomaticaEstornavel(
    agendamento: {
        pacoteClienteId?: string | null;
        status: StatusAgendamento;
        concluido: boolean;
        concluidoEm?: Date | null;
        concluidoPor?: OrigemConclusaoAgendamento | null;
    },
    agora: Date,
): boolean {
    const config = getAutoConclusaoConfig();
    return (
        Boolean(agendamento.pacoteClienteId) &&
        agendamento.concluido &&
        agendamento.status !== StatusAgendamento.CANCELADO &&
        agendamento.concluidoPor === OrigemConclusaoAgendamento.AUTOMATICO &&
        estaDentroDaJanelaEstorno(
            agendamento.concluidoEm ?? null,
            agora,
            config.janelaEstornoHoras,
        )
    );
}

export async function concluirAutomaticamente(
    agendamento: { id: string; pacoteClienteId: string; servicoId: string },
    agora: Date,
    aPartirDe: Date,
    corte: Date,
) {
    return agendamentoRepository.concluirComPacote(
        agendamento.id,
        agendamento.pacoteClienteId,
        agendamento.servicoId,
        OrigemConclusaoAgendamento.AUTOMATICO,
        agora,
        { aPartirDe, corte },
    );
}

export function obterEstadoConclusao(
    agendamento: {
        pacoteClienteId: string | null;
        status: StatusAgendamento;
        concluido: boolean;
        concluidoEm?: Date | null;
        concluidoPor?: OrigemConclusaoAgendamento | null;
        dataHoraInicio: Date;
        dataHoraFim: Date;
    },
    agora = new Date(),
) {
    const config = getAutoConclusaoConfig();
    return {
        concluidoEm: agendamento.concluidoEm,
        concluidoPor: agendamento.concluidoPor,
        estornavel: ehConclusaoAutomaticaEstornavel(agendamento, agora),
        autoConclusaoPendente:
            config.enabled &&
            Boolean(agendamento.pacoteClienteId) &&
            !agendamento.concluido &&
            agendamento.status !== StatusAgendamento.CANCELADO &&
            agendamento.dataHoraInicio >= config.aPartirDe! &&
            agendamento.dataHoraFim < agora,
    };
}

export async function concluir(
    id: string,
    aplicarParaLote = false,
    agora = new Date(),
) {
    try {
        const { agendamento, resultado } = await concluirInterno(id, agora);

        const agendamentosAfetados = agendamento.loteId
            ? await propagarStatusParaLote(
                  agendamento.loteId,
                  id,
                  aplicarParaLote,
                  async (siblingId) => {
                      await concluirInterno(siblingId, agora);
                  },
                  agora,
              )
            : [];

        await enfileirarSemFalhar([
            resultado.agendamento.id,
            ...agendamentosAfetados,
        ]);

        return { ...resultado.agendamento, agendamentosAfetados };
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao concluir agendamento.', 500);
    }
}

export async function vincularPacote(id: string, pacoteClienteId: string) {
    try {
        const agendamento = await agendamentoRepository.buscarPorId(id);

        if (!agendamento) {
            throw new AppError('Agendamento não encontrado.', 404);
        }

        validarStatusPermiteVinculo(agendamento);

        const pacoteCliente = await validarPacoteCliente(
            pacoteClienteId,
            agendamento.servicoId,
        );

        if (pacoteCliente?.clienteId !== agendamento.clienteId) {
            throw new AppError(
                'Pacote não pertence ao cliente do agendamento.',
                400,
            );
        }

        const atualizado = await agendamentoRepository.atualizarPacoteClienteId(
            id,
            pacoteClienteId,
        );
        notificarSnapshotAutoConclusao(
            atualizado,
            pacoteCliente?.status ?? null,
        );
        return atualizado;
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao vincular pacote ao agendamento.', 500);
    }
}

export async function listarNumerosDoPacote(id: string) {
    try {
        return await agendamentoRepository.listarNumerosDoPacote(id);
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao listar números do pacote.', 500);
    }
}

export async function trocarNumeroNoPacote(id: string, numero: number) {
    try {
        return await agendamentoRepository.trocarNumeroNoPacote(id, numero);
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao alterar número do pacote.', 500);
    }
}

export async function desvincularPacote(id: string) {
    try {
        const agendamento = await agendamentoRepository.buscarPorId(id);

        if (!agendamento) {
            throw new AppError('Agendamento não encontrado.', 404);
        }

        validarStatusPermiteVinculo(agendamento);

        if (!agendamento.pacoteClienteId) {
            throw new AppError('Agendamento não está vinculado a pacote.', 400);
        }

        const atualizado = await agendamentoRepository.atualizarPacoteClienteId(
            id,
            null,
        );
        notificarSnapshotAutoConclusao(atualizado, null);
        return atualizado;
    } catch (error) {
        if (error instanceof AppError) {
            throw error;
        }

        throw new AppError('Erro ao desvincular pacote do agendamento.', 500);
    }
}
