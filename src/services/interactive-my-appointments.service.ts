import { StatusAgendamento } from '@prisma/client';
import { formatInTimeZone } from 'date-fns-tz';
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
} from '../whatsapp/interactive-booking-constants';
import {
    encodeInteractiveAction,
    type AppointmentInteractiveAction,
} from '../whatsapp/interactive-ids';
import type { WhatsAppInteractiveMessage } from '../whatsapp/types';
import { sendWhatsAppInteractive } from '../whatsapp/whatsapp-outbound.service';
import * as agendamentoService from './agendamento.service';
import {
    addToHistory,
    buscarAgendamentosAtivosFuturosPorTelefone,
    esquecerConfirmacaoRecente,
    formatarDataComDiaDaSemana,
    sendWhatsAppText,
} from './gemini.service';
import { TIME_ZONE } from './horario-funcionamento';

type AgendamentoDoCliente = Awaited<
    ReturnType<typeof buscarAgendamentosAtivosFuturosPorTelefone>
>[number];

const MAX_DESCRICAO = 72;

function descrever(agendamento: AgendamentoDoCliente): string {
    const servico = nomeDoAtendimento(
        agendamento.servico,
        agendamento.servicoAdicional,
    );
    return `${servico}, ${formatarDataComDiaDaSemana(new Date(agendamento.dataHoraInicio))}`;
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
    const servico = Array.from(
        nomeDoAtendimento(agendamento.servico, agendamento.servicoAdicional),
    );
    return servico.length <= MAX_DESCRICAO
        ? servico.join('')
        : `${servico.slice(0, MAX_DESCRICAO - 1).join('')}…`;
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
    agendamento: AgendamentoDoCliente,
    body: string,
): WhatsAppInteractiveMessage {
    return {
        type: 'buttons',
        body,
        buttons: [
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
    try {
        await agendamentoService.cancelar(agendamento.id);
    } catch (error) {
        log(phone, 'falha_cancelamento', agendamento.id, error);
        await sendWhatsAppText(phone, MY_APPOINTMENTS_CANCEL_FAILED_TEXT);
        return;
    }
    log(phone, 'cancelado', agendamento.id);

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
 */
export async function processarAcaoMeusHorarios(
    phone: string,
    action: AppointmentInteractiveAction,
): Promise<void> {
    const agendamentos = await carregarAgendamentos(phone);
    if (!agendamentos) {
        await sendWhatsAppText(phone, MY_APPOINTMENTS_LOAD_FAILED_TEXT);
        return;
    }

    const agendamento = agendamentos.find(
        (item) => item.id === action.appointmentId,
    );
    if (
        !agendamento ||
        (action.type === 'cancel-confirm' &&
            chaveInicio(agendamento) !== action.dateTime)
    ) {
        log(phone, 'desatualizado', action.appointmentId);
        await mostrarAgendamentos(
            phone,
            agendamentos,
            MY_APPOINTMENTS_STALE_TEXT,
        );
        return;
    }

    const descricao = descrever(agendamento);
    switch (action.type) {
        case 'appointment':
            await responder(
                phone,
                `Quero ver o horário: ${descricao}`,
                mensagemDoAgendamento(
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
