export type InteractiveMenuAction = 'agendar' | 'meus' | 'humano' | 'outro';

export type DecodedInteractiveAction =
    | { type: 'menu'; action: InteractiveMenuAction }
    | { type: 'service'; serviceId: string };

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

export function encodeInteractiveAction(
    action: DecodedInteractiveAction,
): string {
    if (action.type === 'menu') {
        if (!MENU_ACTIONS.has(action.action)) {
            throw new Error('Ação de menu interativo inválida.');
        }
        return `menu:${action.action}`;
    }

    if (!validServiceId(action.serviceId)) {
        throw new Error('ID de serviço interativo inválido.');
    }
    return `svc:${action.serviceId}`;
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

    return null;
}
