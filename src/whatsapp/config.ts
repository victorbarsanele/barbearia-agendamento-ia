import { isFilaEsperaEnabled } from '../config/fila-espera';
import { isLembreteDiarioEnabled } from '../config/lembrete-diario';
import { normalizarTelefone } from '../utils/telefone';
import { validateWhatsAppAllowlist } from './allowlist';
import { canonicalizeYCloudPhone } from './ycloud-inbound.adapter';

export type WhatsAppProvider = 'evolution' | 'ycloud';

export function isWhatsAppInteractiveEnabled(): boolean {
    return process.env.WHATSAPP_INTERACTIVE_ENABLED === 'true';
}

export function isInteractiveDeterministicSummaryEnabled(): boolean {
    return process.env.INTERACTIVE_DETERMINISTIC_SUMMARY_ENABLED === 'true';
}

/**
 * Quando o Gemini precisa do serviço para consultar horários, o backend envia
 * a lista interativa de serviços em vez de deixar o Gemini perguntar em texto.
 * Desligada por padrão; exige também o fluxo interativo ativo para o telefone.
 */
export function isInteractiveServiceMenuOnMissingEnabled(): boolean {
    return (
        process.env.WHATSAPP_INTERACTIVE_SERVICE_MENU_ON_MISSING_ENABLED ===
        'true'
    );
}

/**
 * Allowlist por funcionalidade. Vazia: vale para todos.
 * Preenchida sem nenhuma entrada válida: ninguém (falha fechada, sem derrubar o boot).
 */
function telefoneNaAllowlistDaFlag(
    configured: string | undefined,
    telefone: string,
): boolean {
    if (configured === undefined || configured.trim() === '') {
        return true;
    }
    const phone = canonicalizeYCloudPhone(telefone);
    if (phone === null) {
        return false;
    }
    return configured
        .split(',')
        .map((entry) => canonicalizeYCloudPhone(entry.trim()))
        .some((entry) => entry !== null && entry === phone);
}

/** Restringe a funcionalidade acima por telefone, pela allowlist própria. */
export function isInteractiveServiceMenuOnMissingAtivoPara(
    telefone: string,
): boolean {
    if (!isInteractiveServiceMenuOnMissingEnabled()) {
        return false;
    }
    return telefoneNaAllowlistDaFlag(
        process.env.WHATSAPP_INTERACTIVE_SERVICE_MENU_ON_MISSING_ALLOWLIST,
        telefone,
    );
}

/**
 * "Meus horários" respondido pelo backend, com botão para desmarcar.
 * Desligada por padrão; exige também o fluxo interativo ativo para o telefone.
 * A allowlist segue a mesma regra das demais flags.
 */
export function isInteractiveMyAppointmentsAtivoPara(
    telefone: string,
): boolean {
    return (
        process.env.WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ENABLED === 'true' &&
        telefoneNaAllowlistDaFlag(
            process.env.WHATSAPP_INTERACTIVE_MY_APPOINTMENTS_ALLOWLIST,
            telefone,
        )
    );
}

/**
 * Botão "Reagendar" em "Meus horários". Desligada por padrão e separada, porque
 * a flag de "Meus horários", que esta exige, já está em produção.
 */
export function isInteractiveRescheduleAtivoPara(telefone: string): boolean {
    return (
        process.env.WHATSAPP_INTERACTIVE_RESCHEDULE_ENABLED === 'true' &&
        isInteractiveMyAppointmentsAtivoPara(telefone) &&
        telefoneNaAllowlistDaFlag(
            process.env.WHATSAPP_INTERACTIVE_RESCHEDULE_ALLOWLIST,
            telefone,
        )
    );
}

/**
 * Fila de espera. Desligada por padrão; a oferta depende de template da YCloud e
 * a escolha entre trocar e manter o horário, do fluxo interativo.
 */
export function isFilaEsperaAtivaPara(telefone: string): boolean {
    return (
        isFilaEsperaEnabled() &&
        getWhatsAppProvider() === 'ycloud' &&
        telefoneNaAllowlistDaFlag(
            process.env.FILA_ESPERA_ALLOWLIST,
            telefone,
        ) &&
        interactiveAtivoPara(telefone).ativo
    );
}

/**
 * Lembrete diário. Desligado por padrão; ativo, também faz o lembrete manual do
 * painel usar o template com o botão Cancelar, que depende de aprovação da Meta.
 */
export function isLembreteDiarioAtivoPara(telefone: string): boolean {
    return (
        isLembreteDiarioEnabled() &&
        getWhatsAppProvider() === 'ycloud' &&
        telefoneNaAllowlistDaFlag(
            process.env.LEMBRETE_DIARIO_ALLOWLIST,
            telefone,
        )
    );
}

export interface WhatsAppInteractiveDecision {
    ativo: boolean;
    motivo: 'desativado' | 'todos' | 'allowlist' | 'fora_da_allowlist';
}

function getWhatsAppInteractiveAllowlist(): {
    active: boolean;
    phones: ReadonlySet<string>;
} {
    const configured = process.env.WHATSAPP_INTERACTIVE_ALLOWLIST;
    if (configured === undefined || configured.trim() === '') {
        return { active: false, phones: new Set() };
    }

    const phones = new Set(
        configured
            .split(',')
            .map((entry) => canonicalizeYCloudPhone(entry.trim()))
            .filter(
                (entry): entry is string =>
                    entry !== null && /^\d{8,15}$/.test(entry),
            ),
    );
    if (phones.size === 0) {
        throw new Error(
            'WHATSAPP_INTERACTIVE_ALLOWLIST contém conteúdo, mas nenhuma entrada válida.',
        );
    }

    return { active: true, phones };
}

export function interactiveAtivoPara(
    telefone: string,
): WhatsAppInteractiveDecision {
    const digits = telefone.replace(/\D/g, '');
    const phone = canonicalizeYCloudPhone(telefone);
    let decision: WhatsAppInteractiveDecision;

    if (!isWhatsAppInteractiveEnabled()) {
        decision = { ativo: false, motivo: 'desativado' };
    } else {
        const allowlist = getWhatsAppInteractiveAllowlist();
        if (!allowlist.active) {
            decision = { ativo: true, motivo: 'todos' };
        } else {
            const ativo =
                phone !== null &&
                /^\d{8,15}$/.test(phone) &&
                allowlist.phones.has(phone);
            decision = {
                ativo,
                motivo: ativo ? 'allowlist' : 'fora_da_allowlist',
            };
        }
    }

    console.info('[WHATSAPP] interactive_access_decision', {
        telefoneFinal: digits.slice(-4),
        ...decision,
    });
    return decision;
}

export function getWhatsAppInteractiveMenuText(): string {
    return (
        process.env.WHATSAPP_INTERACTIVE_MENU_TEXT?.trim() ||
        'Olá! Como posso ajudar?'
    );
}

export function getWhatsAppProvider(): WhatsAppProvider {
    const provider = process.env.WHATSAPP_PROVIDER || 'evolution';

    if (provider !== 'evolution' && provider !== 'ycloud') {
        throw new Error(
            'WHATSAPP_PROVIDER inválido; valores permitidos: evolution, ycloud.',
        );
    }

    return provider;
}

export function validateWhatsAppConfiguration(): void {
    const provider = getWhatsAppProvider();
    validateWhatsAppAllowlist();
    if (isWhatsAppInteractiveEnabled()) {
        getWhatsAppInteractiveAllowlist();
    }

    if (provider === 'evolution') {
        return;
    }

    const requiredVariables = [
        'YCLOUD_API_KEY',
        'YCLOUD_WEBHOOK_SECRET',
        'YCLOUD_FROM_NUMBER',
        'BARBER_PHONE',
    ] as const;
    const missingVariables = requiredVariables.filter(
        (name) => !process.env[name]?.trim(),
    );

    if (missingVariables.length > 0) {
        throw new Error(
            `Configuração YCloud incompleta; variáveis obrigatórias: ${missingVariables.join(', ')}.`,
        );
    }

    const fromNumber = process.env.YCLOUD_FROM_NUMBER?.trim() ?? '';
    if (!/^\+\d{8,15}$/.test(fromNumber)) {
        throw new Error('YCLOUD_FROM_NUMBER deve estar em formato E.164.');
    }

    const normalizedFromNumber = normalizarTelefone(fromNumber);
    const normalizedBarberPhone = normalizarTelefone(
        process.env.BARBER_PHONE?.trim() ?? '',
    );

    if (normalizedBarberPhone === normalizedFromNumber) {
        throw new Error(
            'BARBER_PHONE não pode ser igual a YCLOUD_FROM_NUMBER.',
        );
    }
}

export function getYCloudFromNumber(): string {
    const number = process.env.YCLOUD_FROM_NUMBER?.trim();
    if (!number) {
        throw new Error('YCLOUD_FROM_NUMBER não configurado.');
    }

    return number;
}
