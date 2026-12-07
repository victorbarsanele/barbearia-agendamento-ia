import { normalizarTelefone } from '../utils/telefone';
import { removerIdsInternos } from '../utils/internal-id-filter';
import { getWhatsAppProvider, interactiveAtivoPara } from './config';
import { getWhatsAppAllowlist } from './allowlist';
import { getPendingAgendamentoRepository } from '../repositories/pending-agendamento.repository';
import { limpar as limparResumoEnviado } from '../services/resumo-enviado.store';
import type {
    InteractiveButtons,
    InteractiveList,
    WhatsAppInteractiveMessage,
} from './types';
import { sendWhatsAppText as sendEvolutionText } from './evolution-outbound.adapter';
import {
    sendYCloudInteractive,
    sendYCloudText,
} from './ycloud-outbound.adapter';

const EMPTY_SANITIZED_MESSAGE =
    'Desculpe, não consegui responder agora. Pode repetir, por favor?';

export interface WhatsAppOutboundOptions {
    preservePendingAgendamento?: boolean;
}

let limparStoreResumoEnviado: (telefone: string) => void = limparResumoEnviado;

export function registrarLimpadorResumoEnviado(
    limparStore: (telefone: string) => void,
): void {
    limparStoreResumoEnviado = limparStore;
}

async function invalidarResumoPendente(telefone: string): Promise<void> {
    const phone = normalizarTelefone(telefone);
    if (!phone) return;

    limparStoreResumoEnviado(phone);
    try {
        await getPendingAgendamentoRepository().invalidarResumoEnviado(
            phone,
            new Date(),
        );
    } catch {
        console.error('[WHATSAPP] Falha ao invalidar resumo pendente.', {
            evento: 'falha_ao_invalidar_resumo_pendente',
        });
    }
}

export type WhatsAppInteractiveErrorCode =
    | 'disabled'
    | 'unsupported_provider'
    | 'invalid_recipient'
    | 'recipient_not_allowlisted'
    | 'invalid_message';

export class WhatsAppInteractiveError extends Error {
    constructor(readonly code: WhatsAppInteractiveErrorCode) {
        super(`Envio interativo WhatsApp recusado: ${code}.`);
        this.name = 'WhatsAppInteractiveError';
    }
}

function characterCount(value: string): number {
    return Array.from(value).length;
}

function sanitizeVisibleText(value: string, maxLength: number): string {
    const sanitized = removerIdsInternos(value).text.trim();
    if (!sanitized || characterCount(sanitized) > maxLength) {
        throw new WhatsAppInteractiveError('invalid_message');
    }
    return sanitized;
}

function validateId(value: string, isButton: boolean): string {
    if (
        !value.trim() ||
        characterCount(value) > 200 ||
        (isButton && value !== value.trim())
    ) {
        throw new WhatsAppInteractiveError('invalid_message');
    }
    return value;
}

function sanitizeInteractiveMessage(
    message: WhatsAppInteractiveMessage,
): WhatsAppInteractiveMessage {
    const body = sanitizeVisibleText(message.body, 1024);

    if (message.type === 'buttons') {
        if (message.buttons.length < 1 || message.buttons.length > 3) {
            throw new WhatsAppInteractiveError('invalid_message');
        }

        const titles = new Set<string>();
        const ids = new Set<string>();
        const buttons = message.buttons.map(({ id, title }) => {
            const safeId = validateId(id, true);
            const safeTitle = sanitizeVisibleText(title, 20);
            if (titles.has(safeTitle) || ids.has(safeId)) {
                throw new WhatsAppInteractiveError('invalid_message');
            }
            titles.add(safeTitle);
            ids.add(safeId);
            return { id: safeId, title: safeTitle };
        });

        return { type: 'buttons', body, buttons };
    }

    if (message.rows.length < 1 || message.rows.length > 10) {
        throw new WhatsAppInteractiveError('invalid_message');
    }

    const buttonLabel = sanitizeVisibleText(message.buttonLabel, 20);
    const sectionTitle = message.sectionTitle
        ? sanitizeVisibleText(message.sectionTitle, 24)
        : undefined;
    const ids = new Set<string>();
    const rows = message.rows.map(({ id, title, description }) => {
        const safeId = validateId(id, false);
        if (ids.has(safeId)) {
            throw new WhatsAppInteractiveError('invalid_message');
        }
        ids.add(safeId);
        const safeTitle = sanitizeVisibleText(title, 24);
        const safeDescription = description
            ? removerIdsInternos(description).text.trim()
            : '';
        if (safeDescription && characterCount(safeDescription) > 72) {
            throw new WhatsAppInteractiveError('invalid_message');
        }
        return {
            id: safeId,
            title: safeTitle,
            ...(safeDescription ? { description: safeDescription } : {}),
        };
    });

    return {
        type: 'list',
        body,
        buttonLabel,
        rows,
        ...(sectionTitle ? { sectionTitle } : {}),
    };
}

function getInteractiveItemCount(
    message: InteractiveButtons | InteractiveList,
): number {
    return message.type === 'buttons'
        ? message.buttons.length
        : message.rows.length;
}

export async function sendWhatsAppText(
    recipient: string,
    text: string,
    options: WhatsAppOutboundOptions = {},
): Promise<void> {
    const sanitized = removerIdsInternos(text);
    if (sanitized.count > 0) {
        console.info('[WHATSAPP] IDs internos removidos', {
            quantidade: sanitized.count,
        });
    }
    const outgoingText = sanitized.text.trim()
        ? sanitized.text
        : EMPTY_SANITIZED_MESSAGE;

    if (getWhatsAppProvider() === 'evolution') {
        await sendEvolutionText(recipient, outgoingText);
        if (!options.preservePendingAgendamento) {
            await invalidarResumoPendente(recipient);
        }
        return;
    }

    const phone = normalizarTelefone(recipient);
    if (!phone) {
        return;
    }
    if (process.env.SIMULACAO_WEBHOOK === 'true') {
        console.log(
            `[SIMULACAO WEBHOOK] Destinatário: ${'*'.repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}`,
        );
        return;
    }

    await sendYCloudText(phone, outgoingText);
    if (!options.preservePendingAgendamento) {
        await invalidarResumoPendente(phone);
    }
}

export async function sendWhatsAppInteractive(
    recipient: string,
    message: WhatsAppInteractiveMessage,
    options: WhatsAppOutboundOptions = {},
): Promise<void> {
    const decision = interactiveAtivoPara(recipient);
    if (!decision.ativo) {
        throw new WhatsAppInteractiveError(
            decision.motivo === 'desativado'
                ? 'disabled'
                : 'recipient_not_allowlisted',
        );
    }
    if (getWhatsAppProvider() !== 'ycloud') {
        throw new WhatsAppInteractiveError('unsupported_provider');
    }

    const phone = normalizarTelefone(recipient);
    if (!phone) {
        throw new WhatsAppInteractiveError('invalid_recipient');
    }
    const allowlist = getWhatsAppAllowlist();
    if (allowlist.active && !allowlist.phones.has(phone)) {
        throw new WhatsAppInteractiveError('recipient_not_allowlisted');
    }

    const safeMessage = sanitizeInteractiveMessage(message);
    const itemCount = getInteractiveItemCount(safeMessage);
    if (process.env.SIMULACAO_WEBHOOK === 'true') {
        console.info('[WHATSAPP] Mensagem interativa simulada', {
            tipo: safeMessage.type,
            quantidade: itemCount,
            status: 'simulated',
        });
        return;
    }

    await sendYCloudInteractive(phone, safeMessage);
    if (!options.preservePendingAgendamento) {
        await invalidarResumoPendente(phone);
    }
}
