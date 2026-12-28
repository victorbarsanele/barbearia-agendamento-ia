import {
    StatusAgendamento,
    StatusEntradaFilaEspera,
    StatusOfertaFilaEspera,
} from '@prisma/client';
import { getAgendamentoConfig } from '../config/agendamento';
import {
    FILA_ESPERA_ESCOLHA_TROCA_MINUTOS,
    FILA_ESPERA_MAX_ENTRADAS_ATIVAS,
} from '../config/fila-espera';
import { AppError } from '../lib/app-error';
import { notificarFilaEspera } from '../lib/fila-espera-events';
import {
    getFilaEsperaRepository,
    type OfertaFila,
} from '../repositories/fila-espera.repository';
import { getPendingAgendamentoRepository } from '../repositories/pending-agendamento.repository';
import {
    ehConfirmacaoInequivoca,
    normalizarRespostaCurta,
} from '../utils/confirmacao-cliente';
import { normalizarSemAcentos, validarNomeCliente } from '../utils/nome-cliente';
import { nomeDoAtendimento } from '../utils/servico-adicional';
import { describeSafeError } from '../whatsapp/audio-error';
import { isFilaEsperaAtivaPara } from '../whatsapp/config';
import {
    INTERACTIVE_LIST_MAX_ROWS,
    INTERACTIVE_PERIOD_TITLES,
    WAITLIST_ANY_PERIOD_TITLE,
    WAITLIST_ASK_NAME_TEXT,
    WAITLIST_DAYS_BUTTON,
    WAITLIST_DAYS_PROMPT,
    WAITLIST_DAYS_SECTION,
    WAITLIST_FAILED_TEXT,
    WAITLIST_JOIN_TITLE,
    WAITLIST_LEAVE_TITLE,
    WAITLIST_LEFT_TEXT,
    WAITLIST_LIMIT_TEXT,
    WAITLIST_NOT_IN_QUEUE_TEXT,
    WAITLIST_OTHER_DAYS_TITLE,
    WAITLIST_PERIOD_BUTTON,
    WAITLIST_PERIOD_SECTION,
    WAITLIST_SLOT_TAKEN_TEXT,
    WAITLIST_UNAVAILABLE_TEXT,
} from '../whatsapp/interactive-booking-constants';
import {
    agendamentoDaTroca,
    encodeInteractiveAction,
    separarSelecao,
    type WaitlistInteractiveAction,
} from '../whatsapp/interactive-ids';
import type {
    FilaEsperaButtonAction,
    WhatsAppInteractiveMessage,
} from '../whatsapp/types';
import { sendWhatsAppInteractive } from '../whatsapp/whatsapp-outbound.service';
import { canonicalizeYCloudPhone } from '../whatsapp/ycloud-inbound.adapter';
import * as agendamentoService from './agendamento.service';
import { PERIODO_DA_FILA } from './fila-espera.service';
import {
    addToHistory,
    buscarAgendamentosAtivosFuturosPorTelefone,
    buscarClientePorTelefoneVariantes,
    calcularDiasDisponiveisInterativos,
    criarAgendamentoInterno,
    formatarDataComDiaDaSemana,
    notificarBarbeiroAgendamentoUltimaHora,
    sendWhatsAppText,
    ultimaAtividadeDaConversa,
    type DiaLotadoInterativo,
    type PeriodoDoDia,
} from './gemini.service';
import { getInteractiveFlowStateStore } from './interactive-flow-state.store';

type PeriodoPedido = PeriodoDoDia | 'a';
type AgendamentoDoCliente = Awaited<
    ReturnType<typeof buscarAgendamentosAtivosFuturosPorTelefone>
>[number];
/** 'nao_lotado': o dia não está (mais) lotado; o chamador mostra os horários. */
export type ResultadoFila = 'respondido' | 'nao_lotado';

const MINUTO_MS = 60_000;
const DESCRICAO_PERIODO: Record<PeriodoPedido, string> = {
    m: 'de manhã',
    t: 'à tarde',
    n: 'à noite',
    a: 'em qualquer horário',
};
// Texto que não é nome, embora só tenha letras: "quero cortar hoje".
const PALAVRAS_QUE_NAO_SAO_NOME =
    /\b(?:quero|queria|quer|nao|sim|cancelar?|sair|deixa|horarios?|vagas?|dia|hoje|amanha|obrigad[oa]|corte|cortar|agendar|marcar|desmarcar|oi|ola|bom|boa|qual|quanto|quando|pode|tem|voces?|barbeiro)\b/;

const TEXTO_DO_BOTAO: Record<FilaEsperaButtonAction['action'], string> = {
    quero: 'Quero a vaga',
    nao: 'Agora não',
    sair: 'Sair da fila',
};
const TEXTO_DO_CLIQUE: Record<WaitlistInteractiveAction['type'], string> = {
    'waitlist-days': 'Quero entrar na fila de espera',
    'waitlist-day': 'Quero entrar na fila de espera desse dia',
    'waitlist-period': 'Escolhi o período da fila de espera',
    'waitlist-swap': 'Quero trocar meu horário pela vaga',
    'waitlist-keep': 'Quero manter os horários e ficar com a vaga',
    'waitlist-leave': 'Sair da fila de espera',
};

function telefoneCanonico(phone: string): string {
    return canonicalizeYCloudPhone(phone) ?? phone;
}

function dataCompacta(data: string): string {
    return data.replaceAll('-', '');
}

function dataDaAcao(data: string): string {
    return `${data.slice(0, 4)}-${data.slice(4, 6)}-${data.slice(6, 8)}`;
}

function descreverDia(data: string): string {
    return formatarDataComDiaDaSemana(
        new Date(`${data}T12:00:00-03:00`),
        false,
    );
}

function descreverAgendamento(agendamento: AgendamentoDoCliente): string {
    return `${nomeDoAtendimento(agendamento.servico, agendamento.servicoAdicional)}, ${formatarDataComDiaDaSemana(new Date(agendamento.dataHoraInicio))}`;
}

function descreverOferta(oferta: OfertaFila): string {
    return `${nomeDoAtendimento(oferta.entrada.servico, oferta.entrada.servicoAdicional)}, ${formatarDataComDiaDaSemana(oferta.inicio)}`;
}

function limitar(texto: string, maximo: number): string {
    const letras = Array.from(texto);
    return letras.length <= maximo
        ? texto
        : `${letras.slice(0, maximo - 1).join('')}…`;
}

function log(
    evento: string,
    phone: string,
    dados: Record<string, unknown> = {},
    error?: unknown,
): void {
    const campos = {
        evento,
        telefoneFinal: phone.slice(-4),
        ...dados,
        ...(error === undefined ? {} : { erro: describeSafeError(error) }),
    };
    if (error === undefined) {
        console.info('[FILA ESPERA]', campos);
    } else {
        console.error('[FILA ESPERA]', campos);
    }
}

async function responderTexto(phone: string, texto: string): Promise<void> {
    await sendWhatsAppText(phone, texto);
    addToHistory(phone, 'model', texto);
}

async function responderInterativo(
    phone: string,
    mensagem: WhatsAppInteractiveMessage,
): Promise<void> {
    await sendWhatsAppInteractive(phone, mensagem);
    addToHistory(phone, 'model', mensagem.body);
}

function mensagemComSair(
    entradaId: string,
    body: string,
): WhatsAppInteractiveMessage {
    return {
        type: 'buttons',
        body,
        buttons: [
            {
                id: encodeInteractiveAction({
                    type: 'waitlist-leave',
                    entryId: entradaId,
                }),
                title: WAITLIST_LEAVE_TITLE,
            },
        ],
    };
}

// ---------------------------------------------------------------------------
// Entrada na fila
// ---------------------------------------------------------------------------

async function carregarLotados(selecao: string) {
    const { servico, diasLotados = [] } =
        await calcularDiasDisponiveisInterativos(selecao, undefined, {
            limite: 1,
            incluirLotados: true,
        });
    return { servico, diasLotados };
}

/** Pergunta se o cliente quer a fila de um dia lotado. False: o dia não é lotado. */
export async function oferecerFila(
    phone: string,
    selecao: string,
    data: string,
): Promise<boolean> {
    if (!isFilaEsperaAtivaPara(phone)) {
        return false;
    }
    const { servico, diasLotados } = await carregarLotados(selecao);
    if (!servico || !diasLotados.some((dia) => dia.data === data)) {
        return false;
    }
    getInteractiveFlowStateStore().clear(phone);
    addToHistory(phone, 'user', `Quero ${servico.nome} em ${descreverDia(data)}`);
    await responderInterativo(phone, {
        type: 'buttons',
        body: `Não há horário livre para ${servico.nome} em ${descreverDia(data)}. Quer entrar na fila de espera? Se abrir vaga, avisamos por aqui.`,
        buttons: [
            {
                id: encodeInteractiveAction({
                    type: 'waitlist-day',
                    serviceId: selecao,
                    date: dataCompacta(data),
                }),
                title: WAITLIST_JOIN_TITLE,
            },
            {
                id: encodeInteractiveAction({
                    type: 'days-more',
                    serviceId: selecao,
                    date: dataCompacta(data),
                }),
                title: WAITLIST_OTHER_DAYS_TITLE,
            },
        ],
    });
    return true;
}

export async function enviarDiasLotados(
    phone: string,
    selecao: string,
    diasLotados: DiaLotadoInterativo[],
    aviso?: string,
): Promise<void> {
    getInteractiveFlowStateStore().clear(phone);
    if (aviso) {
        addToHistory(phone, 'user', 'Quero ver os dias disponíveis');
    }
    await responderInterativo(phone, {
        type: 'list',
        body: `${aviso ? `${aviso}\n\n` : ''}${WAITLIST_DAYS_PROMPT}`,
        buttonLabel: WAITLIST_DAYS_BUTTON,
        sectionTitle: WAITLIST_DAYS_SECTION,
        rows: diasLotados.slice(0, INTERACTIVE_LIST_MAX_ROWS).map((dia) => ({
            id: encodeInteractiveAction({
                type: 'waitlist-day',
                serviceId: selecao,
                date: dataCompacta(dia.data),
            }),
            title: limitar(descreverDia(dia.data), 24),
        })),
    });
}

async function enviarPeriodos(
    phone: string,
    selecao: string,
    nomeServico: string,
    dia: DiaLotadoInterativo,
): Promise<void> {
    const periodos: PeriodoPedido[] = [...dia.periodos, 'a'];
    await responderInterativo(phone, {
        type: 'list',
        body: `Fila de espera para ${nomeServico} em ${descreverDia(dia.data)}. Qual período serve para você?`,
        buttonLabel: WAITLIST_PERIOD_BUTTON,
        sectionTitle: WAITLIST_PERIOD_SECTION,
        rows: periodos.map((periodo) => ({
            id: encodeInteractiveAction({
                type: 'waitlist-period',
                serviceId: selecao,
                date: dataCompacta(dia.data),
                period: periodo,
            }),
            title:
                periodo === 'a'
                    ? WAITLIST_ANY_PERIOD_TITLE
                    : INTERACTIVE_PERIOD_TITLES[periodo],
        })),
    });
}

/** Na troca de horário, a fila é do serviço que o cliente já tem marcado. */
async function resolverServicoDaSelecao(
    phone: string,
    selecao: string,
): Promise<{ servicoId: string; servicoAdicionalId?: string | null } | null> {
    const agendamentoId = agendamentoDaTroca(selecao);
    if (!agendamentoId) {
        return separarSelecao(selecao);
    }
    const agendamento = (
        await buscarAgendamentosAtivosFuturosPorTelefone(phone)
    ).find((item) => item.id === agendamentoId);
    return agendamento
        ? {
              servicoId: agendamento.servicoId,
              servicoAdicionalId: agendamento.servicoAdicionalId,
          }
        : null;
}

async function gravarEntrada(
    phone: string,
    selecao: string,
    data: string,
    periodo: PeriodoPedido,
    nomeCliente: string,
): Promise<void> {
    getInteractiveFlowStateStore().clear(phone);
    const servico = await resolverServicoDaSelecao(phone, selecao);
    if (!servico) {
        await responderTexto(phone, WAITLIST_UNAVAILABLE_TEXT);
        return;
    }
    const resultado = await getFilaEsperaRepository().entrar(
        {
            telefone: telefoneCanonico(phone),
            nomeCliente,
            servicoId: servico.servicoId,
            servicoAdicionalId: servico.servicoAdicionalId ?? null,
            data,
            periodo: PERIODO_DA_FILA[periodo],
        },
        FILA_ESPERA_MAX_ENTRADAS_ATIVAS,
    );
    if (resultado.resultado === 'limite') {
        await responderTexto(phone, WAITLIST_LIMIT_TEXT);
        return;
    }
    const { entrada } = resultado;
    log('entrada', phone, {
        entradaId: entrada.id,
        resultado: resultado.resultado,
    });
    await responderInterativo(
        phone,
        mensagemComSair(
            entrada.id,
            `Pronto! Você está na fila de espera de ${nomeDoAtendimento(entrada.servico, entrada.servicoAdicional)} em ${descreverDia(data)}, ${DESCRICAO_PERIODO[periodo]}. Se abrir vaga, avisamos por aqui.\n\nIsso ainda não é um agendamento.`,
        ),
    );
}

/** Sem período, pergunta; com ele, entra na fila ou pede o nome de quem é novo. */
export async function entrarNaFila(
    phone: string,
    selecao: string,
    data: string,
    periodo?: PeriodoPedido,
): Promise<ResultadoFila> {
    const { servico, diasLotados } = await carregarLotados(selecao);
    const dia = diasLotados.find((item) => item.data === data);
    if (!servico || !dia) {
        return 'nao_lotado';
    }
    const escolhido =
        periodo ?? (dia.periodos.length === 1 ? ('a' as const) : undefined);
    if (
        !escolhido ||
        (escolhido !== 'a' && !dia.periodos.includes(escolhido))
    ) {
        await enviarPeriodos(phone, selecao, servico.nome, dia);
        return 'respondido';
    }

    const cliente = await buscarClientePorTelefoneVariantes(phone);
    if (!cliente) {
        getInteractiveFlowStateStore().set(phone, {
            serviceId: selecao,
            data,
            periodo: escolhido,
            etapa: 'nome_fila',
        });
        await responderTexto(phone, WAITLIST_ASK_NAME_TEXT);
        return 'respondido';
    }
    await gravarEntrada(phone, selecao, data, escolhido, cliente.nome);
    return 'respondido';
}

/**
 * Resposta ao pedido de nome. Texto que não parece nome encerra a etapa e
 * devolve false, para seguir o atendimento normal.
 */
export async function processarNomeDaFila(
    phone: string,
    text: string,
): Promise<boolean> {
    const store = getInteractiveFlowStateStore();
    const estado = store.get(phone);
    if (estado?.etapa !== 'nome_fila' || !estado.data) {
        return false;
    }
    if (
        !isFilaEsperaAtivaPara(phone) ||
        /[?\d]/.test(text) ||
        PALAVRAS_QUE_NAO_SAO_NOME.test(
            normalizarSemAcentos(text).toLocaleLowerCase('pt-BR'),
        )
    ) {
        store.clear(phone);
        return false;
    }
    addToHistory(phone, 'user', text);
    const nome = validarNomeCliente(text);
    if (!nome.ok) {
        await responderTexto(phone, WAITLIST_ASK_NAME_TEXT);
        return true;
    }
    try {
        await gravarEntrada(
            phone,
            estado.serviceId,
            estado.data,
            estado.periodo ?? 'a',
            nome.nome,
        );
    } catch (error) {
        log('falha_entrada', phone, {}, error);
        await responderTexto(phone, WAITLIST_FAILED_TEXT);
    }
    return true;
}

async function sairDaFila(phone: string, entradaId: string): Promise<void> {
    const saiu = await getFilaEsperaRepository().encerrarEntrada(
        entradaId,
        StatusEntradaFilaEspera.SAIU,
        telefoneCanonico(phone),
    );
    if (saiu) {
        log('saida', phone, { entradaId });
        notificarFilaEspera({ tipo: 'avaliar' });
    }
    await responderTexto(
        phone,
        saiu ? WAITLIST_LEFT_TEXT : WAITLIST_NOT_IN_QUEUE_TEXT,
    );
}

// ---------------------------------------------------------------------------
// Resposta à oferta
// ---------------------------------------------------------------------------

async function obterOfertaDoTelefone(
    phone: string,
    ofertaId: string,
): Promise<OfertaFila | null> {
    const oferta = await getFilaEsperaRepository().obterOferta(ofertaId);
    return oferta?.entrada.telefone === telefoneCanonico(phone) ? oferta : null;
}

/** Clique em oferta que não vale mais: explica e diz se ele continua na fila. */
async function responderOfertaEncerrada(
    phone: string,
    ofertaId: string,
): Promise<void> {
    // Relê: o estado pode ter mudado entre a primeira leitura e a transição.
    const oferta = await obterOfertaDoTelefone(phone, ofertaId);
    if (!oferta) {
        await responderTexto(phone, WAITLIST_UNAVAILABLE_TEXT);
        return;
    }
    if (oferta.status === StatusOfertaFilaEspera.ACEITA) {
        await responderTexto(
            phone,
            `Essa vaga já é sua: ${descreverOferta(oferta)}.`,
        );
        return;
    }
    if (oferta.status === StatusOfertaFilaEspera.CONFIRMANDO) {
        await responderTexto(
            phone,
            'Já estou confirmando essa vaga. Aguarde só um instante.',
        );
        return;
    }
    if (oferta.entrada.status === StatusEntradaFilaEspera.ATIVA) {
        await responderInterativo(
            phone,
            mensagemComSair(
                oferta.entradaId,
                'O prazo dessa vaga acabou. Você continua na fila de espera desse dia, e avisamos se abrir outra.',
            ),
        );
        return;
    }
    await responderTexto(
        phone,
        'O prazo dessa vaga acabou e você não está mais na fila de espera desse dia. Se ainda quiser, é só entrar de novo.',
    );
}

async function carregarAgendamentos(
    phone: string,
): Promise<AgendamentoDoCliente[]> {
    return (await buscarAgendamentosAtivosFuturosPorTelefone(phone)).filter(
        (item) =>
            !item.concluido && item.status !== StatusAgendamento.CONCLUIDO,
    );
}

async function perguntarTroca(
    phone: string,
    oferta: OfertaFila,
    agendamentos: AgendamentoDoCliente[],
): Promise<void> {
    const vaga = descreverOferta(oferta);
    const manter = encodeInteractiveAction({
        type: 'waitlist-keep',
        offerId: oferta.id,
    });
    const trocar = (agendamento: AgendamentoDoCliente) =>
        encodeInteractiveAction({
            type: 'waitlist-swap',
            offerId: oferta.id,
            appointmentId: agendamento.id,
        });
    const [unico] = agendamentos;
    if (unico && agendamentos.length === 1) {
        await responderInterativo(phone, {
            type: 'buttons',
            body: `A vaga é: ${vaga}.\n\nVocê já tem ${descreverAgendamento(unico)}. Quer trocar por essa vaga ou manter os dois?`,
            buttons: [
                { id: trocar(unico), title: 'Trocar' },
                { id: manter, title: 'Manter os dois' },
            ],
        });
        return;
    }
    await responderInterativo(phone, {
        type: 'list',
        body: `A vaga é: ${vaga}.\n\nVocê já tem outros horários marcados. Quer trocar algum deles por essa vaga?`,
        buttonLabel: 'Ver opções',
        sectionTitle: 'Seus horários',
        rows: [
            { id: manter, title: 'Manter todos' },
            ...agendamentos
                .slice(0, INTERACTIVE_LIST_MAX_ROWS - 1)
                .map((agendamento) => ({
                    id: trocar(agendamento),
                    title: limitar(
                        `Trocar ${formatarDataComDiaDaSemana(new Date(agendamento.dataHoraInicio), false)}`,
                        24,
                    ),
                    description: limitar(descreverAgendamento(agendamento), 72),
                })),
        ],
    });
}

type ResultadoReserva =
    | { ok: true; clienteNome: string; aviso?: string }
    | { ok: false; preenchida: boolean };

async function criarNaVaga(oferta: OfertaFila): Promise<ResultadoReserva> {
    const { entrada } = oferta;
    const criado = await criarAgendamentoInterno({
        nomeCliente: entrada.nomeCliente,
        telefone: entrada.telefone,
        servicoId: entrada.servicoId,
        servicoAdicionalId: entrada.servicoAdicionalId,
        dataHoraInicio: oferta.inicio.toISOString(),
    });
    return criado.sucesso
        ? { ok: true, clienteNome: criado.agendamento.cliente }
        : { ok: false, preenchida: criado.tipo !== 'inesperado' };
}

function liberarHorario(agendamento: AgendamentoDoCliente): void {
    notificarFilaEspera({
        tipo: 'vaga-aberta',
        inicio: new Date(agendamento.dataHoraInicio),
        fim: new Date(agendamento.dataHoraFim),
    });
}

/**
 * Mesmo serviço: altera o agendamento, sem mexer no pacote. Serviço diferente:
 * cria o novo antes de cancelar o antigo, para o cliente nunca ficar sem nenhum.
 */
async function trocarPelaVaga(
    phone: string,
    oferta: OfertaFila,
    agendamento: AgendamentoDoCliente,
): Promise<ResultadoReserva> {
    const { entrada } = oferta;
    if (
        agendamento.servicoId === entrada.servicoId &&
        (agendamento.servicoAdicionalId ?? null) === entrada.servicoAdicionalId
    ) {
        try {
            await agendamentoService.atualizar(agendamento.id, {
                clienteId: agendamento.clienteId,
                servicoId: agendamento.servicoId,
                dataHoraInicio: oferta.inicio.toISOString(),
                status: StatusAgendamento.AGENDADO,
                origem: 'GEMINI',
            });
        } catch (error) {
            log('falha_troca', phone, { ofertaId: oferta.id }, error);
            return {
                ok: false,
                preenchida:
                    error instanceof AppError &&
                    (error.statusCode === 409 || error.statusCode === 422),
            };
        }
        liberarHorario(agendamento);
        return { ok: true, clienteNome: agendamento.cliente.nome };
    }

    const criado = await criarNaVaga(oferta);
    if (!criado.ok) {
        return criado;
    }
    try {
        await agendamentoService.cancelar(agendamento.id);
    } catch (error) {
        log('falha_cancelar_antigo', phone, { ofertaId: oferta.id }, error);
        return {
            ...criado,
            aviso: `Não consegui desmarcar o horário anterior (${descreverAgendamento(agendamento)}): por enquanto, os dois estão valendo.`,
        };
    }
    liberarHorario(agendamento);
    return criado;
}

async function confirmarVaga(
    phone: string,
    oferta: OfertaFila,
    de: StatusOfertaFilaEspera,
    trocarPor?: AgendamentoDoCliente,
): Promise<void> {
    const repository = getFilaEsperaRepository();
    if (
        !(await repository.transicionarOferta(
            oferta.id,
            [de],
            StatusOfertaFilaEspera.CONFIRMANDO,
            { venceDepoisDe: new Date() },
        ))
    ) {
        await responderOfertaEncerrada(phone, oferta.id);
        return;
    }

    let resultado: ResultadoReserva;
    try {
        resultado = trocarPor
            ? await trocarPelaVaga(phone, oferta, trocarPor)
            : await criarNaVaga(oferta);
    } catch (error) {
        log('falha_aceite', phone, { ofertaId: oferta.id }, error);
        resultado = { ok: false, preenchida: false };
    }

    if (!resultado.ok) {
        log('aceite_recusado', phone, { ofertaId: oferta.id });
        await repository.transicionarOferta(
            oferta.id,
            [StatusOfertaFilaEspera.CONFIRMANDO],
            StatusOfertaFilaEspera.FALHOU,
        );
        notificarFilaEspera({ tipo: 'avaliar' });
        await responderTexto(
            phone,
            resultado.preenchida
                ? WAITLIST_SLOT_TAKEN_TEXT
                : WAITLIST_FAILED_TEXT,
        );
        return;
    }

    // Já agendado: falha daqui em diante não pode virar "não consegui confirmar".
    log('aceite', phone, { ofertaId: oferta.id, troca: Boolean(trocarPor) });
    try {
        await repository.concluirAceite(oferta.id, oferta.entradaId);
    } catch (error) {
        log('falha_concluir_aceite', phone, { ofertaId: oferta.id }, error);
    }
    notificarFilaEspera({ tipo: 'avaliar' });
    notificarBarbeiroAgendamentoUltimaHora(
        {
            cliente: resultado.clienteNome,
            servico: nomeDoAtendimento(
                oferta.entrada.servico,
                oferta.entrada.servicoAdicional,
            ),
        },
        oferta.inicio,
    );
    const complemento =
        resultado.aviso ??
        (trocarPor
            ? `Seu horário anterior (${descreverAgendamento(trocarPor)}) foi liberado.`
            : '');
    await responderTexto(
        phone,
        `Horário confirmado: ${descreverOferta(oferta)}.${complemento ? ` ${complemento}` : ''}`,
    );
}

async function aceitarOferta(phone: string, oferta: OfertaFila): Promise<void> {
    const agora = new Date();
    const aguardaEscolha =
        oferta.status === StatusOfertaFilaEspera.ESCOLHENDO_TROCA;
    if (
        (oferta.status !== StatusOfertaFilaEspera.ABERTA && !aguardaEscolha) ||
        oferta.expiraEm <= agora
    ) {
        await responderOfertaEncerrada(phone, oferta.id);
        return;
    }
    const agendamentos = await carregarAgendamentos(phone);
    if (agendamentos.length === 0) {
        await confirmarVaga(phone, oferta, oferta.status);
        return;
    }
    if (!aguardaEscolha) {
        const limite =
            oferta.inicio.getTime() -
            getAgendamentoConfig().minAntecedenciaMinutos * MINUTO_MS;
        const expiraEm = new Date(
            Math.max(
                oferta.expiraEm.getTime(),
                Math.min(
                    agora.getTime() +
                        FILA_ESPERA_ESCOLHA_TROCA_MINUTOS * MINUTO_MS,
                    limite,
                ),
            ),
        );
        if (
            !(await getFilaEsperaRepository().transicionarOferta(
                oferta.id,
                [StatusOfertaFilaEspera.ABERTA],
                StatusOfertaFilaEspera.ESCOLHENDO_TROCA,
                { venceDepoisDe: agora, expiraEm },
            ))
        ) {
            await responderOfertaEncerrada(phone, oferta.id);
            return;
        }
    }
    await perguntarTroca(phone, oferta, agendamentos);
}

async function recusarOferta(phone: string, oferta: OfertaFila): Promise<void> {
    if (
        !(await getFilaEsperaRepository().transicionarOferta(
            oferta.id,
            [
                StatusOfertaFilaEspera.ABERTA,
                StatusOfertaFilaEspera.ESCOLHENDO_TROCA,
            ],
            StatusOfertaFilaEspera.RECUSADA,
            { venceDepoisDe: new Date() },
        ))
    ) {
        await responderOfertaEncerrada(phone, oferta.id);
        return;
    }
    log('recusa', phone, { ofertaId: oferta.id });
    notificarFilaEspera({ tipo: 'avaliar' });
    await responderInterativo(
        phone,
        mensagemComSair(
            oferta.entradaId,
            'Tudo bem! Você continua na fila de espera desse dia, e avisamos se abrir outra vaga.',
        ),
    );
}

/** Botões do template de oferta. */
export async function processarCliqueOferta(
    phone: string,
    action: FilaEsperaButtonAction,
): Promise<void> {
    const oferta = isFilaEsperaAtivaPara(phone)
        ? await obterOfertaDoTelefone(phone, action.ofertaId)
        : null;
    if (!oferta) {
        await responderTexto(phone, WAITLIST_UNAVAILABLE_TEXT);
        return;
    }
    addToHistory(phone, 'user', TEXTO_DO_BOTAO[action.action]);
    switch (action.action) {
        case 'quero':
            await aceitarOferta(phone, oferta);
            return;
        case 'nao':
            await recusarOferta(phone, oferta);
            return;
        case 'sair':
            await sairDaFila(phone, oferta.entradaId);
            return;
    }
}

/** "Sim" ou "quero" digitado no lugar do botão, se a oferta for o assunto atual. */
export async function tentarAceitePorTexto(
    phone: string,
    text: string,
): Promise<boolean> {
    if (
        !(
            ehConfirmacaoInequivoca(text) ||
            /^(?:sim )?(?:eu )?quero(?: sim| a vaga| essa vaga)?$/.test(
                normalizarRespostaCurta(text),
            )
        ) ||
        !isFilaEsperaAtivaPara(phone)
    ) {
        return false;
    }
    try {
        const agora = new Date();
        const oferta = await getFilaEsperaRepository().obterOfertaAguardando(
            telefoneCanonico(phone),
            agora,
        );
        if (
            !oferta ||
            // Houve conversa depois da oferta: o "sim" pode ser sobre outra coisa.
            (ultimaAtividadeDaConversa(phone) ?? 0) >
                oferta.criadoEm.getTime() ||
            (await getPendingAgendamentoRepository().obterValido(phone, agora))
        ) {
            return false;
        }
        addToHistory(phone, 'user', text);
        await aceitarOferta(phone, oferta);
        return true;
    } catch (error) {
        log('falha_aceite_texto', phone, {}, error);
        await responderTexto(phone, WAITLIST_FAILED_TEXT);
        return true;
    }
}

/** Cliques em listas e botões do fluxo da fila. */
export async function processarAcaoFila(
    phone: string,
    action: WaitlistInteractiveAction,
): Promise<ResultadoFila> {
    if (!isFilaEsperaAtivaPara(phone)) {
        await responderTexto(phone, WAITLIST_UNAVAILABLE_TEXT);
        return 'respondido';
    }
    addToHistory(phone, 'user', TEXTO_DO_CLIQUE[action.type]);
    try {
        switch (action.type) {
            case 'waitlist-days': {
                const { diasLotados } = await carregarLotados(action.serviceId);
                if (diasLotados.length === 0) {
                    await responderTexto(
                        phone,
                        'No momento não há dias lotados: já dá para escolher um horário livre.',
                    );
                    return 'nao_lotado';
                }
                await enviarDiasLotados(phone, action.serviceId, diasLotados);
                return 'respondido';
            }
            case 'waitlist-day':
                return await entrarNaFila(
                    phone,
                    action.serviceId,
                    dataDaAcao(action.date),
                );
            case 'waitlist-period':
                return await entrarNaFila(
                    phone,
                    action.serviceId,
                    dataDaAcao(action.date),
                    action.period,
                );
            case 'waitlist-leave':
                await sairDaFila(phone, action.entryId);
                return 'respondido';
            case 'waitlist-keep':
            case 'waitlist-swap': {
                const oferta = await obterOfertaDoTelefone(
                    phone,
                    action.offerId,
                );
                if (oferta?.status !== StatusOfertaFilaEspera.ESCOLHENDO_TROCA) {
                    await responderOfertaEncerrada(phone, action.offerId);
                    return 'respondido';
                }
                if (action.type === 'waitlist-keep') {
                    await confirmarVaga(phone, oferta, oferta.status);
                    return 'respondido';
                }
                const agendamento = (await carregarAgendamentos(phone)).find(
                    (item) => item.id === action.appointmentId,
                );
                if (!agendamento) {
                    // O horário a trocar mudou: recomeça a escolha com o que há agora.
                    await aceitarOferta(phone, oferta);
                    return 'respondido';
                }
                await confirmarVaga(phone, oferta, oferta.status, agendamento);
                return 'respondido';
            }
        }
    } catch (error) {
        log('falha_acao', phone, { acao: action.type }, error);
        await responderTexto(phone, WAITLIST_FAILED_TEXT);
        return 'respondido';
    }
}
