import { StatusAgendamento } from '@prisma/client';
import { formatInTimeZone } from 'date-fns-tz';
import { AppError } from '../lib/app-error';
import { notificarFilaEspera } from '../lib/fila-espera-events';
import { nomeDoAtendimento } from '../utils/servico-adicional';
import { describeSafeError } from '../whatsapp/audio-error';
import {
    INTERACTIVE_LIST_MAX_ROWS,
    MY_APPOINTMENTS_BOOK_TITLE,
    MY_APPOINTMENTS_CANCEL_FAILED_TEXT,
    MY_APPOINTMENTS_CANCEL_TITLE,
    MY_APPOINTMENTS_CONFIRM_TITLE,
    MY_APPOINTMENTS_EMPTY_TEXT,
    MY_APPOINTMENTS_KEEP_TITLE,
    MY_APPOINTMENTS_LIST_BUTTON,
    MY_APPOINTMENTS_LIST_PROMPT,
    MY_APPOINTMENTS_LIST_SECTION,
    MY_APPOINTMENTS_LOAD_FAILED_TEXT,
    MY_APPOINTMENTS_STALE_TEXT,
    RESCHEDULE_CONFIRM_TITLE,
    RESCHEDULE_FAILED_TEXT,
    RESCHEDULE_OTHER_SLOT_TITLE,
    RESCHEDULE_TITLE,
} from '../whatsapp/interactive-booking-constants';
import {
    encodeInteractiveAction,
    selecaoDeTroca,
    type AppointmentInteractiveAction,
} from '../whatsapp/interactive-ids';
import {
    interactiveAtivoPara,
    isInteractiveMyAppointmentsAtivoPara,
    isInteractiveRescheduleAtivoPara,
} from '../whatsapp/config';
import { LEMBRETE_TEXTO_CANCELAR_DIGITANDO } from '../whatsapp/ycloud-lembrete';
import type { WhatsAppInteractiveMessage } from '../whatsapp/types';
import { sendWhatsAppInteractive } from '../whatsapp/whatsapp-outbound.service';
import * as agendamentoService from './agendamento.service';
import { avisarBarbeiroCancelamento } from './aviso-cancelamento-barbeiro.service';
import {
    addToHistory,
    buscarAgendamentosAtivosFuturosPorTelefone,
    esquecerConfirmacaoRecente,
    formatarDataComDiaDaSemana,
    sendWhatsAppText,
} from './gemini.service';
import { TIME_ZONE } from './horario-funcionamento';
import { getInteractiveFlowStateStore } from './interactive-flow-state.store';

type AgendamentoDoCliente = Awaited<
    ReturnType<typeof buscarAgendamentosAtivosFuturosPorTelefone>
>[number];

type AcaoInicioTroca = Extract<
    AppointmentInteractiveAction,
    { type: 'reschedule-start' }
>;
type AcaoConfirmacaoTroca = Extract<
    AppointmentInteractiveAction,
    { type: 'reschedule-confirm' }
>;

const MAX_DESCRICAO = 72;

function nomeDoServico(agendamento: AgendamentoDoCliente): string {
    return nomeDoAtendimento(agendamento.servico, agendamento.servicoAdicional);
}

function descrever(agendamento: AgendamentoDoCliente): string {
    return `${nomeDoServico(agendamento)}, ${formatarDataComDiaDaSemana(new Date(agendamento.dataHoraInicio))}`;
}

function chaveInicio(agendamento: AgendamentoDoCliente): string {
    return formatInTimeZone(
        new Date(agendamento.dataHoraInicio),
        TIME_ZONE,
        'yyyyMMddHHmm',
    );
}

/** Ex.: "Sáb 12/12 às 15:30" (cabe nos 24 caracteres do título da linha). */
function tituloDaLinha(agendamento: AgendamentoDoCliente): string {
    const inicio = new Date(agendamento.dataHoraInicio);
    const dia = new Intl.DateTimeFormat('pt-BR', {
        timeZone: TIME_ZONE,
        weekday: 'short',
    })
        .format(inicio)
        .replace('.', '');
    return `${dia.charAt(0).toLocaleUpperCase('pt-BR')}${dia.slice(1)} ${formatInTimeZone(inicio, TIME_ZONE, "dd/MM 'às' HH:mm")}`;
}

function descricaoDaLinha(agendamento: AgendamentoDoCliente): string {
    const servico = Array.from(nomeDoServico(agendamento));
    return servico.length <= MAX_DESCRICAO
        ? servico.join('')
        : `${servico.slice(0, MAX_DESCRICAO - 1).join('')}…`;
}

function liberarParaFila(agendamento: AgendamentoDoCliente): void {
    notificarFilaEspera({
        tipo: 'vaga-aberta',
        inicio: new Date(agendamento.dataHoraInicio),
        fim: new Date(agendamento.dataHoraFim),
    });
}

function log(
    phone: string,
    resultado: string,
    agendamentoId: string | null,
    erro?: unknown,
): void {
    const dados = {
        telefoneFinal: phone.slice(-4),
        resultado,
        agendamentoId,
        ...(erro === undefined ? {} : { erro: describeSafeError(erro) }),
    };
    if (erro === undefined) {
        console.info('[WHATSAPP] meus_horarios', dados);
    } else {
        console.warn('[WHATSAPP] meus_horarios', dados);
    }
}

/** Agendamentos futuros e ativos do telefone; null quando a consulta falha. */
async function carregarAgendamentos(
    phone: string,
): Promise<AgendamentoDoCliente[] | null> {
    try {
        return (
            await buscarAgendamentosAtivosFuturosPorTelefone(phone)
        ).filter(
            (item) =>
                !item.concluido && item.status !== StatusAgendamento.CONCLUIDO,
        );
    } catch (error) {
        log(phone, 'falha_consulta', null, error);
        return null;
    }
}

function mensagemComAgendar(body: string): WhatsAppInteractiveMessage {
    return {
        type: 'buttons',
        body,
        buttons: [
            {
                id: encodeInteractiveAction({
                    type: 'menu',
                    action: 'agendar',
                }),
                title: MY_APPOINTMENTS_BOOK_TITLE,
            },
        ],
    };
}

function mensagemDoAgendamento(
    phone: string,
    agendamento: AgendamentoDoCliente,
    body: string,
): WhatsAppInteractiveMessage {
    return {
        type: 'buttons',
        body,
        buttons: [
            ...(isInteractiveRescheduleAtivoPara(phone)
                ? [
                      {
                          id: encodeInteractiveAction({
                              type: 'reschedule-start',
                              appointmentId: agendamento.id,
                          }),
                          title: RESCHEDULE_TITLE,
                      },
                  ]
                : []),
            {
                id: encodeInteractiveAction({
                    type: 'cancel-ask',
                    appointmentId: agendamento.id,
                }),
                title: MY_APPOINTMENTS_CANCEL_TITLE,
            },
        ],
    };
}

/** Envia e registra o turno, para o Gemini entender o que o cliente digitar depois. */
async function responder(
    phone: string,
    textoCliente: string,
    message: WhatsAppInteractiveMessage,
    textoHistorico = message.body,
): Promise<void> {
    await sendWhatsAppInteractive(phone, message);
    addToHistory(phone, 'user', textoCliente);
    addToHistory(phone, 'model', textoHistorico);
}

async function mostrarAgendamentos(
    phone: string,
    agendamentos: AgendamentoDoCliente[],
    aviso?: string,
): Promise<void> {
    const prefixo = aviso ? `${aviso}\n\n` : '';
    const textoCliente = 'Quero ver meus horários agendados';

    if (agendamentos.length === 0) {
        await responder(
            phone,
            textoCliente,
            mensagemComAgendar(`${prefixo}${MY_APPOINTMENTS_EMPTY_TEXT}`),
        );
        return;
    }

    if (agendamentos.length === 1) {
        const agendamento = agendamentos[0]!;
        await responder(
            phone,
            textoCliente,
            mensagemDoAgendamento(
                phone,
                agendamento,
                `${prefixo}Seu próximo horário: ${descrever(agendamento)}.`,
            ),
        );
        return;
    }

    const visiveis = agendamentos.slice(0, INTERACTIVE_LIST_MAX_ROWS);
    const body = `${prefixo}${MY_APPOINTMENTS_LIST_PROMPT}`;
    await responder(
        phone,
        textoCliente,
        {
            type: 'list',
            body,
            buttonLabel: MY_APPOINTMENTS_LIST_BUTTON,
            sectionTitle: MY_APPOINTMENTS_LIST_SECTION,
            rows: visiveis.map((agendamento) => ({
                id: encodeInteractiveAction({
                    type: 'appointment',
                    appointmentId: agendamento.id,
                }),
                title: tituloDaLinha(agendamento),
                description: descricaoDaLinha(agendamento),
            })),
        },
        `${body}\n${visiveis.map((item) => `- ${descrever(item)}`).join('\n')}`,
    );
}

export async function enviarMeusHorarios(phone: string): Promise<void> {
    const agendamentos = await carregarAgendamentos(phone);
    if (!agendamentos) {
        await sendWhatsAppText(phone, MY_APPOINTMENTS_LOAD_FAILED_TEXT);
        return;
    }
    await mostrarAgendamentos(phone, agendamentos);
}

async function desmarcar(
    phone: string,
    agendamento: AgendamentoDoCliente,
): Promise<void> {
    let cancelado: Awaited<ReturnType<typeof agendamentoService.cancelar>>;
    try {
        cancelado = await agendamentoService.cancelar(agendamento.id);
    } catch (error) {
        log(phone, 'falha_cancelamento', agendamento.id, error);
        await sendWhatsAppText(phone, MY_APPOINTMENTS_CANCEL_FAILED_TEXT);
        return;
    }
    log(phone, 'cancelado', agendamento.id);
    avisarBarbeiroCancelamento(cancelado);
    liberarParaFila(agendamento);

    // Já cancelado: falha de envio daqui em diante não pode virar "não consegui desmarcar".
    const texto = `Horário desmarcado: ${descrever(agendamento)}.`;
    try {
        await responder(phone, 'Sim, desmarcar', mensagemComAgendar(texto));
    } catch (error) {
        log(phone, 'falha_envio_confirmacao', agendamento.id, error);
        await sendWhatsAppText(phone, texto);
    }
}

/**
 * O ID do clique nunca é confiável sozinho: o agendamento é procurado entre os
 * ativos e futuros do telefone que clicou, o que valida dono, status e data.
 * Com `inicioVisto`, exige também que o horário seja o que o cliente viu.
 * Devolve null depois de já ter respondido ao cliente.
 */
async function obterAgendamentoAtual(
    phone: string,
    agendamentoId: string,
    inicioVisto?: string,
): Promise<AgendamentoDoCliente | null> {
    const agendamentos = await carregarAgendamentos(phone);
    if (!agendamentos) {
        await sendWhatsAppText(phone, MY_APPOINTMENTS_LOAD_FAILED_TEXT);
        return null;
    }

    const agendamento = agendamentos.find((item) => item.id === agendamentoId);
    if (
        agendamento &&
        (inicioVisto === undefined || chaveInicio(agendamento) === inicioVisto)
    ) {
        return agendamento;
    }

    log(phone, 'desatualizado', agendamentoId);
    getInteractiveFlowStateStore().clear(phone);
    await mostrarAgendamentos(phone, agendamentos, MY_APPOINTMENTS_STALE_TEXT);
    return null;
}

/** A troca só segue enquanto o agendamento for do telefone, ativo e futuro. */
export async function validarTroca(
    phone: string,
    agendamentoId: string,
): Promise<boolean> {
    return (await obterAgendamentoAtual(phone, agendamentoId)) !== null;
}

export async function perguntarTroca(
    phone: string,
    agendamentoId: string,
    data: string,
    horario: string,
): Promise<void> {
    const agendamento = await obterAgendamentoAtual(phone, agendamentoId);
    if (!agendamento) {
        return;
    }
    const atual = new Date(agendamento.dataHoraInicio);
    const novo = new Date(`${data}T${horario}:00-03:00`);
    const dataCompacta = data.replaceAll('-', '');

    // O estado fica vivo para um "sim" digitado alterar este agendamento.
    esquecerConfirmacaoRecente(phone);
    getInteractiveFlowStateStore().set(phone, {
        serviceId: selecaoDeTroca(agendamentoId),
        data,
        etapa: 'confirmacao_troca',
    });
    await responder(
        phone,
        `Quero trocar para ${formatarDataComDiaDaSemana(novo)}`,
        {
            type: 'buttons',
            body: `Trocar ${nomeDoServico(agendamento)} de ${formatarDataComDiaDaSemana(atual)} para ${formatarDataComDiaDaSemana(novo)}?`,
            buttons: [
                {
                    id: encodeInteractiveAction({
                        type: 'reschedule-confirm',
                        appointmentId: agendamentoId,
                        from: chaveInicio(agendamento),
                        to: `${dataCompacta}${horario.replace(':', '')}`,
                    }),
                    title: RESCHEDULE_CONFIRM_TITLE,
                },
                {
                    id: encodeInteractiveAction({
                        type: 'day',
                        serviceId: selecaoDeTroca(agendamentoId),
                        date: dataCompacta,
                    }),
                    title: RESCHEDULE_OTHER_SLOT_TITLE,
                },
                {
                    id: encodeInteractiveAction({
                        type: 'cancel-keep',
                        appointmentId: agendamentoId,
                    }),
                    title: MY_APPOINTMENTS_KEEP_TITLE,
                },
            ],
        },
    );
}

/**
 * Grava a troca. Devolve 'recusado' quando o novo horário deixou de valer, para
 * o chamador reenviar a lista; nos demais casos o cliente já foi respondido.
 */
export async function confirmarTroca(
    phone: string,
    action: AcaoConfirmacaoTroca,
): Promise<'respondido' | 'recusado'> {
    const agendamento = await obterAgendamentoAtual(
        phone,
        action.appointmentId,
        action.from,
    );
    if (!agendamento) {
        return 'respondido';
    }

    const { to } = action;
    const novoInicio = `${to.slice(0, 4)}-${to.slice(4, 6)}-${to.slice(6, 8)}T${to.slice(8, 10)}:${to.slice(10, 12)}:00-03:00`;
    esquecerConfirmacaoRecente(phone);
    try {
        await agendamentoService.atualizar(agendamento.id, {
            clienteId: agendamento.clienteId,
            servicoId: agendamento.servicoId,
            dataHoraInicio: novoInicio,
            status: StatusAgendamento.AGENDADO,
            origem: 'GEMINI',
        });
    } catch (error) {
        if (
            error instanceof AppError &&
            (error.statusCode === 409 || error.statusCode === 422)
        ) {
            log(phone, 'troca_recusada', agendamento.id, error);
            return 'recusado';
        }
        log(phone, 'falha_troca', agendamento.id, error);
        await sendWhatsAppText(phone, RESCHEDULE_FAILED_TEXT);
        return 'respondido';
    }
    log(phone, 'trocado', agendamento.id);
    liberarParaFila(agendamento);

    // Já gravado: falha de envio daqui em diante não pode virar "não consegui trocar".
    const texto = `Horário alterado: ${nomeDoServico(agendamento)}, ${formatarDataComDiaDaSemana(new Date(novoInicio))}.`;
    await sendWhatsAppText(phone, texto);
    addToHistory(phone, 'user', 'Confirmar troca');
    addToHistory(phone, 'model', texto);
    return 'respondido';
}

export async function processarAcaoMeusHorarios(
    phone: string,
    action: Exclude<
        AppointmentInteractiveAction,
        AcaoInicioTroca | AcaoConfirmacaoTroca
    >,
): Promise<void> {
    const agendamento = await obterAgendamentoAtual(
        phone,
        action.appointmentId,
        action.type === 'cancel-confirm' ? action.dateTime : undefined,
    );
    if (!agendamento) {
        return;
    }

    const descricao = descrever(agendamento);
    switch (action.type) {
        case 'appointment':
            await responder(
                phone,
                `Quero ver o horário: ${descricao}`,
                mensagemDoAgendamento(
                    phone,
                    agendamento,
                    `Horário escolhido: ${descricao}.`,
                ),
            );
            return;
        case 'cancel-ask':
            esquecerConfirmacaoRecente(phone);
            await responder(phone, 'Desmarcar', {
                type: 'buttons',
                body: `Desmarcar ${descricao}?`,
                buttons: [
                    {
                        id: encodeInteractiveAction({
                            type: 'cancel-confirm',
                            appointmentId: agendamento.id,
                            dateTime: chaveInicio(agendamento),
                        }),
                        title: MY_APPOINTMENTS_CONFIRM_TITLE,
                    },
                    {
                        id: encodeInteractiveAction({
                            type: 'cancel-keep',
                            appointmentId: agendamento.id,
                        }),
                        title: MY_APPOINTMENTS_KEEP_TITLE,
                    },
                ],
            });
            return;
        case 'cancel-keep': {
            const texto = `Certo, seu horário está mantido: ${descricao}.`;
            await sendWhatsAppText(phone, texto);
            addToHistory(phone, 'user', 'Manter horário');
            addToHistory(phone, 'model', texto);
            return;
        }
        case 'cancel-confirm':
            esquecerConfirmacaoRecente(phone);
            await desmarcar(phone, agendamento);
            return;
    }
}

/**
 * Botão Cancelar do lembrete: pergunta antes de desmarcar. Sem os botões
 * interativos o "Sim, desmarcar" não funcionaria, então orienta a digitar.
 */
export async function pedirCancelamentoPeloLembrete(
    phone: string,
    agendamentoId: string,
): Promise<void> {
    if (
        !interactiveAtivoPara(phone).ativo ||
        !isInteractiveMyAppointmentsAtivoPara(phone)
    ) {
        await sendWhatsAppText(phone, LEMBRETE_TEXTO_CANCELAR_DIGITANDO);
        return;
    }
    getInteractiveFlowStateStore().clear(phone);
    await processarAcaoMeusHorarios(phone, {
        type: 'cancel-ask',
        appointmentId: agendamentoId,
    });
}
