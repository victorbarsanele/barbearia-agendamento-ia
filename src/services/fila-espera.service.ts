import {
    EstadoEscalonamento,
    PeriodoFilaEspera,
    StatusEntradaFilaEspera,
    StatusOfertaFilaEspera,
} from '@prisma/client';
import { formatInTimeZone } from 'date-fns-tz';
import { getAgendamentoConfig } from '../config/agendamento';
import {
    FILA_ESPERA_MAX_IGNORADAS,
    getFilaEsperaConfig,
} from '../config/fila-espera';
import { getEscalationStateRepository } from '../repositories/escalation-state.repository';
import {
    dataDoBanco,
    getFilaEsperaRepository,
    type EntradaFila,
    type VagaFila,
} from '../repositories/fila-espera.repository';
import { chaveDataEmBrasilia } from '../utils/dia-semana';
import { runExclusive } from '../utils/phone-queue';
import { nomeDoAtendimento } from '../utils/servico-adicional';
import { getWhatsAppAllowlist } from '../whatsapp/allowlist';
import { describeSafeError } from '../whatsapp/audio-error';
import { isFilaEsperaAtivaPara } from '../whatsapp/config';
import {
    FILA_ESPERA_TEMPLATE_NOME,
    montarBotoesTemplateFilaEspera,
} from '../whatsapp/ycloud-fila-espera';
import { sendYCloudTemplate } from '../whatsapp/ycloud-outbound.adapter';
import {
    addToHistory,
    buscarAgendamentosAtivosFuturosPorTelefone,
    calcularHorariosDiaInterativo,
    formatarDataComDiaDaSemana,
    periodoDoHorario,
    type PeriodoDoDia,
} from './gemini.service';
import { TIME_ZONE } from './horario-funcionamento';
import { numeroEstaIgnorado } from './numero-ignorado-whatsapp.service';

const MINUTO_MS = 60_000;
const HORA_MS = 60 * MINUTO_MS;
export const CONFIRMACAO_PARADA_MS = 5 * MINUTO_MS;
const NOVA_TENTATIVA_MS = 5 * MINUTO_MS;
/** Uma avaliação por vez: duas vagas não disputam o mesmo cliente. */
const CHAVE_MOTOR = 'fila-espera:motor';

export const PERIODO_DA_FILA: Record<PeriodoDoDia | 'a', PeriodoFilaEspera> = {
    m: PeriodoFilaEspera.MANHA,
    t: PeriodoFilaEspera.TARDE,
    n: PeriodoFilaEspera.NOITE,
    a: PeriodoFilaEspera.QUALQUER,
};

function instante(data: string, horario: string): Date {
    return new Date(`${data}T${horario}:00-03:00`);
}

function logFalha(
    evento: string,
    error: unknown,
    dados: Record<string, unknown> = {},
): void {
    console.error('[FILA ESPERA] falha', {
        evento,
        ...dados,
        erro: describeSafeError(error),
    });
}

export function selecaoDaEntrada(
    entrada: Pick<EntradaFila, 'servicoId' | 'servicoAdicionalId'>,
): string {
    return entrada.servicoAdicionalId
        ? `${entrada.servicoId}.${entrada.servicoAdicionalId}`
        : entrada.servicoId;
}

export function estaNaJanelaDeEnvio(agora: Date): boolean {
    const { horaInicio, horaFim } = getFilaEsperaConfig();
    const hora = Number(formatInTimeZone(agora, TIME_ZONE, 'H'));
    return hora >= horaInicio && hora < horaFim;
}

export function proximaJanelaDeEnvio(agora: Date): Date {
    const { horaInicio } = getFilaEsperaConfig();
    const inicio = instante(
        chaveDataEmBrasilia(agora),
        `${String(horaInicio).padStart(2, '0')}:00`,
    );
    return inicio > agora ? inicio : new Date(inicio.getTime() + 24 * HORA_MS);
}

/**
 * Horário a oferecer dentro da vaga: precisa tocar o intervalo liberado, caber no
 * período pedido e continuar agendável até o fim do prazo de resposta.
 */
export function escolherHorario(args: {
    data: string;
    horarios: string[];
    duracaoMinutos: number;
    periodo: PeriodoFilaEspera;
    vaga: Pick<VagaFila, 'inicio' | 'fim'>;
    inicioMinimo: Date;
}): { inicio: Date; fim: Date } | null {
    const distancia = (inicio: Date) =>
        Math.abs(inicio.getTime() - args.vaga.inicio.getTime());
    const candidatos = args.horarios
        .filter(
            (horario) =>
                args.periodo === PeriodoFilaEspera.QUALQUER ||
                PERIODO_DA_FILA[periodoDoHorario(horario)] === args.periodo,
        )
        .map((horario) => {
            const inicio = instante(args.data, horario);
            return {
                inicio,
                fim: new Date(
                    inicio.getTime() + args.duracaoMinutos * MINUTO_MS,
                ),
            };
        })
        .filter(
            ({ inicio, fim }) =>
                inicio >= args.inicioMinimo &&
                inicio < args.vaga.fim &&
                fim > args.vaga.inicio,
        )
        .sort((a, b) => distancia(a.inicio) - distancia(b.inicio));
    return candidatos[0] ?? null;
}

async function podeReceberOferta(
    entrada: EntradaFila,
    agora: Date,
): Promise<boolean> {
    const { telefone } = entrada;
    const allowlist = getWhatsAppAllowlist();
    if (
        !isFilaEsperaAtivaPara(telefone) ||
        (allowlist.active && !allowlist.phones.has(telefone)) ||
        (await numeroEstaIgnorado(telefone))
    ) {
        return false;
    }
    const estado = await getEscalationStateRepository().obter(telefone, agora);
    return !estado || estado.estado === EstadoEscalonamento.BOT;
}

/** Quem marcou horário naquele dia depois de entrar na fila já foi atendido. */
async function jaMarcouNoDia(
    entrada: EntradaFila,
    data: string,
): Promise<boolean> {
    const agendamentos = await buscarAgendamentosAtivosFuturosPorTelefone(
        entrada.telefone,
    );
    return agendamentos.some(
        (agendamento) =>
            chaveDataEmBrasilia(new Date(agendamento.dataHoraInicio)) ===
                data && new Date(agendamento.createdAt) > entrada.criadoEm,
    );
}

async function enviarOferta(
    entrada: EntradaFila,
    ofertaId: string,
    inicio: Date,
    expiraEm: Date,
): Promise<boolean> {
    const servico = nomeDoAtendimento(
        entrada.servico,
        entrada.servicoAdicional,
    );
    const quando = formatarDataComDiaDaSemana(inicio);
    const prazo = formatInTimeZone(expiraEm, TIME_ZONE, 'HH:mm');
    const repository = getFilaEsperaRepository();
    let messageId: string;
    try {
        const resposta = await sendYCloudTemplate(
            entrada.telefone,
            FILA_ESPERA_TEMPLATE_NOME,
            [servico, quando, prazo].map((text) => ({ type: 'text', text })),
            montarBotoesTemplateFilaEspera(ofertaId),
        );
        if (!resposta.id?.trim()) {
            throw new Error('Resposta YCloud sem ID da mensagem.');
        }
        messageId = resposta.id;
    } catch (error) {
        logFalha('envio_oferta', error, { ofertaId });
        await repository.transicionarOferta(
            ofertaId,
            [StatusOfertaFilaEspera.ABERTA],
            StatusOfertaFilaEspera.FALHOU,
        );
        return false;
    }

    // Já enviada: falha daqui em diante não pode liberar a vaga para outro cliente.
    try {
        await repository.registrarEnvio(ofertaId, messageId);
    } catch (error) {
        logFalha('registro_envio', error, { ofertaId });
    }
    addToHistory(
        entrada.telefone,
        'model',
        `Abriu uma vaga na fila de espera: ${servico}, ${quando}. O cliente tem até ${prazo} para responder pelos botões da mensagem.`,
    );
    console.info('[FILA ESPERA] oferta_enviada', {
        ofertaId,
        telefoneFinal: entrada.telefone.slice(-4),
    });
    return true;
}

async function processarVaga(vaga: VagaFila, agora: Date): Promise<void> {
    const repository = getFilaEsperaRepository();
    if (vaga.fim <= agora) {
        await repository.encerrarVaga(vaga.id);
        return;
    }
    const ofertas = await repository.listarOfertasDaVaga(vaga.id);
    if (
        ofertas.some((oferta) => oferta.emAberto) ||
        !estaNaJanelaDeEnvio(agora)
    ) {
        return;
    }

    const config = getFilaEsperaConfig();
    const data = chaveDataEmBrasilia(vaga.inicio);
    const prazoMinutos =
        data === chaveDataEmBrasilia(agora)
            ? config.prazoMesmoDiaMinutos
            : config.prazoMinutos;
    const expiraEm = new Date(agora.getTime() + prazoMinutos * MINUTO_MS);
    const inicioMinimo = new Date(
        expiraEm.getTime() +
            getAgendamentoConfig().minAntecedenciaMinutos * MINUTO_MS,
    );
    const jaOferecidas = new Set(ofertas.map((oferta) => oferta.entradaId));
    let haClienteOcupado = false;

    for (const entrada of await repository.listarAtivas(data)) {
        if (
            jaOferecidas.has(entrada.id) ||
            !(await podeReceberOferta(entrada, agora))
        ) {
            continue;
        }
        if (await repository.entradaTemOfertaEmAberto(entrada.id)) {
            haClienteOcupado = true;
            continue;
        }
        if (await jaMarcouNoDia(entrada, data)) {
            await repository.encerrarEntrada(
                entrada.id,
                StatusEntradaFilaEspera.ATENDIDA,
            );
            continue;
        }

        const disponibilidade = await calcularHorariosDiaInterativo(
            selecaoDaEntrada(entrada),
            data,
        );
        if (disponibilidade.status === 'snapshot_indisponivel') {
            throw new Error('Disponibilidade indisponível.');
        }
        const horario =
            disponibilidade.servico &&
            escolherHorario({
                data,
                horarios: disponibilidade.horarios,
                duracaoMinutos: disponibilidade.servico.duracaoMinutos,
                periodo: entrada.periodo,
                vaga,
                inicioMinimo,
            });
        if (!horario) {
            continue;
        }
        const oferta = await repository.criarOferta({
            vagaId: vaga.id,
            entradaId: entrada.id,
            ...horario,
            expiraEm,
            agora,
        });
        if (
            oferta &&
            (await enviarOferta(entrada, oferta.id, horario.inicio, expiraEm))
        ) {
            return;
        }
    }

    // Com cliente respondendo a outra oferta, a vaga espera: ele pode recusar aquela.
    if (!haClienteOcupado) {
        await repository.encerrarVaga(vaga.id);
    }
}

/**
 * Um ciclo completo do motor. Devolve quando ele precisa rodar de novo, ou null
 * se não há nada esperando.
 */
export function processarFilaEspera(agora = new Date()): Promise<Date | null> {
    return runExclusive(CHAVE_MOTOR, async () => {
        const repository = getFilaEsperaRepository();
        await repository.expirarOfertas(agora, FILA_ESPERA_MAX_IGNORADAS);
        await repository.liberarConfirmacoesParadas(
            new Date(agora.getTime() - CONFIRMACAO_PARADA_MS),
        );
        await repository.expirarEntradasAntesDe(chaveDataEmBrasilia(agora));

        for (const vaga of await repository.listarVagasAbertas()) {
            try {
                await processarVaga(vaga, agora);
            } catch (error) {
                logFalha('processar_vaga', error, { vagaId: vaga.id });
            }
        }

        const prazos = (await repository.listarPrazosEmAberto()).map(
            (oferta) =>
                oferta.status === StatusOfertaFilaEspera.CONFIRMANDO
                    ? oferta.atualizadoEm.getTime() + CONFIRMACAO_PARADA_MS + 1
                    : oferta.expiraEm.getTime(),
        );
        const vagasAbertas = await repository.listarVagasAbertas();
        if (vagasAbertas.length > prazos.length) {
            // Vaga sem oferta: fora da janela de envio, ou falha a tentar de novo.
            prazos.push(
                estaNaJanelaDeEnvio(agora)
                    ? agora.getTime() + NOVA_TENTATIVA_MS
                    : proximaJanelaDeEnvio(agora).getTime(),
            );
        }
        return prazos.length > 0 ? new Date(Math.min(...prazos)) : null;
    });
}
