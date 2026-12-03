export type InteractiveMenuAction = 'agendar' | 'meus' | 'humano' | 'outro';

export type DecodedInteractiveAction =
    | { type: 'menu'; action: InteractiveMenuAction }
    | { type: 'service'; serviceId: string }
    | { type: 'day'; serviceId: string; date: string }
    | { type: 'other-date'; serviceId: string };

const MAX_INTERACTIVE_ID_LENGTH = 200;
const SERVICE_ID_PATTERN = /^[A-Za-z0-9_-]+$/u;
const MENU_ACTIONS = new Set<InteractiveMenuAction>([
    'agendar',
    'meus',
    'humano',
    'outro',
]);

function validServiceId(value: string): boolean {
    return (
        value.length > 0 &&
        SERVICE_ID_PATTERN.test(value) &&
        `svc:${value}`.length <= MAX_INTERACTIVE_ID_LENGTH
    );
}

function validDate(value: string): boolean {
    if (!/^\d{8}$/u.test(value)) {
        return false;
    }

    const year = Number(value.slice(0, 4));
    const month = Number(value.slice(4, 6));
    const day = Number(value.slice(6, 8));
    if (year < 1) {
        return false;
    }
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);

    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
    );
}

function validServiceIdForPrefix(serviceId: string, prefix: string): boolean {
    return (
        serviceId.length > 0 &&
        SERVICE_ID_PATTERN.test(serviceId) &&
        `${prefix}${serviceId}`.length <= MAX_INTERACTIVE_ID_LENGTH
    );
}

export function encodeInteractiveAction(
    action: DecodedInteractiveAction,
): string {
    if (action.type === 'menu') {
        if (!MENU_ACTIONS.has(action.action)) {
            throw new Error('Ação de menu interativo inválida.');
        }
        return `menu:${action.action}`;
    }

    if (action.type === 'service') {
        if (!validServiceId(action.serviceId)) {
            throw new Error('ID de serviço interativo inválido.');
        }
        return `svc:${action.serviceId}`;
    }

    if (action.type === 'other-date') {
        if (!validServiceIdForPrefix(action.serviceId, 'dia:outra:')) {
            throw new Error('ID de serviço interativo inválido.');
        }
        return `dia:outra:${action.serviceId}`;
    }

    if (
        !validServiceIdForPrefix(action.serviceId, 'dia:') ||
        !validDate(action.date)
    ) {
        throw new Error('ID de serviço interativo inválido.');
    }
    const encoded = `dia:${action.serviceId}:${action.date}`;
    if (encoded.length > MAX_INTERACTIVE_ID_LENGTH) {
        throw new Error('ID de serviço interativo inválido.');
    }
    return encoded;
}

export function decodeInteractiveAction(
    value: unknown,
): DecodedInteractiveAction | null {
    if (
        typeof value !== 'string' ||
        Array.from(value).length > MAX_INTERACTIVE_ID_LENGTH
    ) {
        return null;
    }

    if (value.startsWith('menu:')) {
        const action = value.slice('menu:'.length) as InteractiveMenuAction;
        return MENU_ACTIONS.has(action) ? { type: 'menu', action } : null;
    }

    if (value.startsWith('svc:')) {
        const serviceId = value.slice('svc:'.length);
        return validServiceId(serviceId)
            ? { type: 'service', serviceId }
            : null;
    }

    if (value.startsWith('dia:outra:')) {
        const serviceId = value.slice('dia:outra:'.length);
        return validServiceIdForPrefix(serviceId, 'dia:outra:')
            ? { type: 'other-date', serviceId }
            : null;
    }

    if (value.startsWith('dia:')) {
        const parts = value.slice('dia:'.length).split(':');
        const [serviceId, date] = parts;
        if (
            parts.length !== 2 ||
            !validServiceIdForPrefix(serviceId, 'dia:') ||
            !validDate(date) ||
            value.length > MAX_INTERACTIVE_ID_LENGTH
        ) {
            return null;
        }
        return { type: 'day', serviceId, date };
    }

    return null;
}
