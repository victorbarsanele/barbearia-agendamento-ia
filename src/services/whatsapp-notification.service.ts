import { normalizarTelefone } from '../utils/telefone';
import { getWhatsAppProvider } from '../whatsapp/config';
import {
    sendYCloudTemplate,
    YCloudTemplateParameter,
} from '../whatsapp/ycloud-outbound.adapter';
import { sendWhatsAppText } from '../whatsapp/whatsapp-outbound.service';

export type WhatsAppNotificationType =
    | 'reagendamento'
    | 'cancelamento'
    | 'atendimento_humano'
    | 'agendamento_ultima_hora'
    | 'cancelamento_ultima_hora';

export type WhatsAppNotificationParameters =
    | {
          tipo: 'reagendamento';
          nomeCliente: string;
          novaData: string;
          novoHorario: string;
          novoHorarioCompleto: string;
          servico: string;
          contatoBarbeiro: string;
      }
    | {
          tipo: 'cancelamento';
          nomeCliente: string;
          data: string;
          horario: string;
          dataHoraCompleta: string;
          servico: string;
          contatoBarbeiro: string;
      }
    | {
          tipo: 'atendimento_humano';
          nomeCliente: string;
          telefoneCliente: string;
          motivo: string;
      }
    | {
          tipo: 'agendamento_ultima_hora';
          nomeCliente: string;
          servicos: string;
          horario: string;
          minutos: string;
      }
    | {
          tipo: 'cancelamento_ultima_hora';
          nomeCliente: string;
          servicos: string;
          horario: string;
          minutos: string;
      };

type RebookingParameters = Omit<
    Extract<WhatsAppNotificationParameters, { tipo: 'reagendamento' }>,
    'tipo'
>;
type CancellationParameters = Omit<
    Extract<WhatsAppNotificationParameters, { tipo: 'cancelamento' }>,
    'tipo'
>;
type HumanSupportParameters = Omit<
    Extract<WhatsAppNotificationParameters, { tipo: 'atendimento_humano' }>,
    'tipo'
>;
type LastMinuteBookingParameters = Omit<
    Extract<
        WhatsAppNotificationParameters,
        { tipo: 'agendamento_ultima_hora' }
    >,
    'tipo'
>;
type LastMinuteCancellationParameters = Omit<
    Extract<
        WhatsAppNotificationParameters,
        { tipo: 'cancelamento_ultima_hora' }
    >,
    'tipo'
>;

const TEMPLATE_NAMES: Record<WhatsAppNotificationType, string> = {
    reagendamento: 'aviso_reagendamento',
    cancelamento: 'aviso_cancelamento',
    atendimento_humano: 'aviso_atendimento_humano_v2',
    agendamento_ultima_hora: 'aviso_agendamento_ultima_hora',
    cancelamento_ultima_hora: 'aviso_cancelamento_ultima_hora',
};

function normalizeParameterWhitespace(value: string): string {
    return value
        .replace(/[\r\n\t]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function sanitizeParameter(value: string): string {
    const sanitized = normalizeParameterWhitespace(value).slice(0, 200);

    return sanitized || 'não informado';
}

function sanitizeClientName(value: string): string {
    const sanitized = Array.from(normalizeParameterWhitespace(value))
        .slice(0, 60)
        .join('');

    return sanitized || 'não informado';
}

function sanitizeRequiredParameter(value: string): string {
    const sanitized = value
        .replace(/[\r\n\t]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);

    if (!sanitized) {
        throw new Error('Parâmetro obrigatório de notificação vazio.');
    }

    return sanitized;
}

function buildLegacyText(parameters: WhatsAppNotificationParameters): string {
    if (parameters.tipo === 'reagendamento') {
        return [
            `Olá ${parameters.nomeCliente}! Seu agendamento foi remarcado pelo barbeiro.`,
            `Nova data: ${parameters.novaData}`,
            `Novo horário: ${parameters.novoHorario} (horário de Brasília)`,
            `Serviço: ${parameters.servico}`,
            `Dúvidas? Entre em contato com o barbeiro: ${parameters.contatoBarbeiro}`,
        ].join('\n');
    }

    if (parameters.tipo === 'cancelamento') {
        return [
            `Olá ${parameters.nomeCliente}! Seu agendamento foi cancelado pelo barbeiro.`,
            `Data: ${parameters.data}`,
            `Horário: ${parameters.horario} (horário de Brasília)`,
            `Serviço: ${parameters.servico}`,
            `Dúvidas? Entre em contato com o barbeiro: ${parameters.contatoBarbeiro}`,
        ].join('\n');
    }

    if (parameters.tipo === 'atendimento_humano') {
        return `Cliente ${parameters.nomeCliente} (${parameters.telefoneCliente}) precisa de atendimento manual (${parameters.motivo}).`;
    }

    if (parameters.tipo === 'cancelamento_ultima_hora') {
        return `Cancelamento de última hora: ${parameters.nomeCliente} desmarcou ${parameters.servicos} das ${parameters.horario}, que começaria em ${parameters.minutos} minutos. O horário está livre na agenda do painel.`;
    }

    return `Novo agendamento de última hora: ${parameters.nomeCliente} (${parameters.servicos}) às ${parameters.horario}, daqui a ${parameters.minutos} minutos. Confira na agenda do painel!`;
}

function buildTemplateParameters(
    parameters: WhatsAppNotificationParameters,
): YCloudTemplateParameter[] {
    const values =
        parameters.tipo === 'reagendamento'
            ? [
                  parameters.nomeCliente,
                  parameters.novoHorarioCompleto,
                  parameters.servico,
                  parameters.contatoBarbeiro,
              ]
            : parameters.tipo === 'cancelamento'
              ? [
                    parameters.nomeCliente,
                    parameters.dataHoraCompleta,
                    parameters.servico,
                    parameters.contatoBarbeiro,
                ]
              : parameters.tipo === 'atendimento_humano'
                ? [
                      parameters.nomeCliente,
                      parameters.telefoneCliente,
                      parameters.motivo,
                  ]
                : [
                      parameters.nomeCliente,
                      parameters.servicos,
                      parameters.horario,
                      parameters.minutos,
                  ];

    return values.map((value) => ({
        type: 'text',
        text: sanitizeParameter(value),
    }));
}

export async function enviarNotificacaoWhatsApp(
    tipo: 'reagendamento',
    destinatario: string,
    parametros: RebookingParameters,
): Promise<string | null>;
export async function enviarNotificacaoWhatsApp(
    tipo: 'cancelamento',
    destinatario: string,
    parametros: CancellationParameters,
): Promise<string | null>;
export async function enviarNotificacaoWhatsApp(
    tipo: 'atendimento_humano',
    destinatario: string,
    parametros: HumanSupportParameters,
): Promise<string | null>;
export async function enviarNotificacaoWhatsApp(
    tipo: 'agendamento_ultima_hora',
    destinatario: string,
    parametros: LastMinuteBookingParameters,
): Promise<string | null>;
export async function enviarNotificacaoWhatsApp(
    tipo: 'cancelamento_ultima_hora',
    destinatario: string,
    parametros: LastMinuteCancellationParameters,
): Promise<string | null>;
export async function enviarNotificacaoWhatsApp(
    tipo: WhatsAppNotificationType,
    destinatario: string,
    parametros:
        | RebookingParameters
        | CancellationParameters
        | HumanSupportParameters
        | LastMinuteBookingParameters
        | LastMinuteCancellationParameters,
): Promise<string | null> {
    const notification = {
        ...parametros,
        tipo,
    } as WhatsAppNotificationParameters;
    const sanitizedNotification =
        notification.tipo === 'agendamento_ultima_hora' ||
        notification.tipo === 'cancelamento_ultima_hora'
            ? {
                  ...notification,
                  nomeCliente: sanitizeRequiredParameter(
                      notification.nomeCliente,
                  ),
                  servicos: sanitizeRequiredParameter(notification.servicos),
                  horario: sanitizeRequiredParameter(notification.horario),
                  minutos: sanitizeRequiredParameter(notification.minutos),
              }
            : notification.tipo === 'atendimento_humano'
              ? {
                    ...notification,
                    nomeCliente: sanitizeClientName(notification.nomeCliente),
                }
              : notification;

    if (getWhatsAppProvider() === 'evolution') {
        const text = buildLegacyText(sanitizedNotification);
        await sendWhatsAppText(destinatario, text);
        return tipo === 'atendimento_humano' ? null : text;
    }

    const phone = normalizarTelefone(destinatario);
    if (!phone) {
        throw new Error('Destinatário WhatsApp inválido.');
    }

    if (process.env.SIMULACAO_WEBHOOK === 'true') {
        console.log(
            `[SIMULACAO WEBHOOK] Destinatário: ${'*'.repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}`,
        );
        return null;
    }

    await sendYCloudTemplate(
        phone,
        TEMPLATE_NAMES[tipo],
        buildTemplateParameters(sanitizedNotification),
    );
    return null;
}
