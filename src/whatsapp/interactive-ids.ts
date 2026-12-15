export type InteractiveMenuAction =
    | 'agendar'
    | 'meus'
    | 'humano'
    | 'outro'
    | 'sobrancelha';

/** Ações sobre um agendamento existente ("Meus horários"). */
export type AppointmentInteractiveAction =
    | { type: 'appointment'; appointmentId: string }
    | { type: 'cancel-ask'; appointmentId: string }
    /** `dateTime` (YYYYMMDDHHmm) é o horário que o cliente viu ao confirmar. */
    | { type: 'cancel-confirm'; appointmentId: string; dateTime: string }
    | { type: 'cancel-keep'; appointmentId: string };

export type DecodedInteractiveAction =
    | AppointmentInteractiveAction
    | { type: 'menu'; action: InteractiveMenuAction }
    | { type: 'service'; serviceId: string }
    | { type: 'day'; serviceId: string; date: string }
    | { type: 'other-date'; serviceId: string }
    /** Próxima página da lista de dias; `date` é o primeiro dia da página (YYYYMMDD, inclusivo). */
    | { type: 'days-more'; serviceId: string; date: string }
    | {
          type: 'period';
          serviceId: string;
          date: string;
          period: 'm' | 't' | 'n';
      }
    | { type: 'slot'; serviceId: string; dateTime: string }
    | {
          type: 'more';
          serviceId: string;
          date: string;
          period: 'm' | 't' | 'n' | 'a';
          offset: number;
      };

const MAX_INTERACTIVE_ID_LENGTH = 200;
/** "<principal>" ou "<principal>.<adicional>". */
const SERVICE_ID_PATTERN = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)?$/u;
const MENU_ACTIONS = new Set<InteractiveMenuAction>([
    'agendar',
    'meus',
    'humano',
    'outro',
    'sobrancelha',
]);
const PERIOD_CODES = new Set(['m', 't', 'n']);
const MORE_PERIOD_CODES = new Set(['m', 't', 'n', 'a']);
const MAX_INTERACTIVE_OFFSET = 47;
const APPOINTMENT_ID_PATTERN = /^[A-Za-z0-9_-]+$/u;
const APPOINTMENT_PREFIXES = {
    appointment: 'ag:',
    'cancel-ask': 'can:',
    'cancel-confirm': 'cok:',
    'cancel-keep': 'cno:',
} as const;

export function isAppointmentAction(
    action: DecodedInteractiveAction,
): action is AppointmentInteractiveAction {
    return action.type in APPOINTMENT_PREFIXES;
}

function encodeAppointmentAction(action: AppointmentInteractiveAction): string {
    const suffix =
        action.type === 'cancel-confirm' ? `:${action.dateTime}` : '';
    const encoded = `${APPOINTMENT_PREFIXES[action.type]}${action.appointmentId}${suffix}`;
    if (decodeAppointmentAction(encoded) === null) {
        throw new Error('ID de agendamento interativo inválido.');
    }
    return encoded;
}

function decodeAppointmentAction(
    value: string,
): AppointmentInteractiveAction | null {
    const type = (
        Object.keys(APPOINTMENT_PREFIXES) as Array<
            AppointmentInteractiveAction['type']
        >
    ).find((key) => value.startsWith(APPOINTMENT_PREFIXES[key]));
    if (!type || value.length > MAX_INTERACTIVE_ID_LENGTH) {
        return null;
    }
    const parts = value.slice(APPOINTMENT_PREFIXES[type].length).split(':');
    const [appointmentId, dateTime] = parts;
    if (!APPOINTMENT_ID_PATTERN.test(appointmentId)) {
        return null;
    }
    if (type === 'cancel-confirm') {
        return parts.length === 2 && validDateTime(dateTime)
            ? { type, appointmentId, dateTime }
            : null;
    }
    return parts.length === 1 ? { type, appointmentId } : null;
}

export function separarSelecao(selecao: string): {
    servicoId: string;
    servicoAdicionalId?: string;
} {
    const [servicoId, servicoAdicionalId] = selecao.split('.');
    return servicoAdicionalId
        ? { servicoId, servicoAdicionalId }
        : { servicoId };
}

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

function validDateTime(value: string): boolean {
    if (!/^\d{12}$/u.test(value) || !validDate(value.slice(0, 8))) {
        return false;
    }
    const hour = Number(value.slice(8, 10));
    const minute = Number(value.slice(10, 12));
    return hour <= 23 && minute <= 59;
}

function validOffset(value: string): number | null {
    if (!/^(0|[1-9]\d*)$/u.test(value)) {
        return null;
    }
    const offset = Number(value);
    return Number.isSafeInteger(offset) && offset <= MAX_INTERACTIVE_OFFSET
        ? offset
        : null;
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
    if (isAppointmentAction(action)) {
        return encodeAppointmentAction(action);
    }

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

    if (action.type === 'days-more') {
        const encoded = `dmais:${action.serviceId}:${action.date}`;
        if (
            !validServiceIdForPrefix(action.serviceId, 'dmais:') ||
            !validDate(action.date) ||
            encoded.length > MAX_INTERACTIVE_ID_LENGTH
        ) {
            throw new Error('ID de serviço interativo inválido.');
        }
        return encoded;
    }

    if (action.type === 'period') {
        const encoded = `per:${action.serviceId}:${action.date}:${action.period}`;
        if (
            !validServiceIdForPrefix(action.serviceId, 'per:') ||
            !validDate(action.date) ||
            !PERIOD_CODES.has(action.period) ||
            encoded.length > MAX_INTERACTIVE_ID_LENGTH
        ) {
            throw new Error('ID de serviço interativo inválido.');
        }
        return encoded;
    }

    if (action.type === 'slot') {
        const encoded = `hor:${action.serviceId}:${action.dateTime}`;
        if (
            !validServiceIdForPrefix(action.serviceId, 'hor:') ||
            !validDateTime(action.dateTime) ||
            encoded.length > MAX_INTERACTIVE_ID_LENGTH
        ) {
            throw new Error('ID de serviço interativo inválido.');
        }
        return encoded;
    }

    if (action.type === 'more') {
        const encoded = `mais:${action.serviceId}:${action.date}:${action.period}:${action.offset}`;
        if (
            !validServiceIdForPrefix(action.serviceId, 'mais:') ||
            !validDate(action.date) ||
            !MORE_PERIOD_CODES.has(action.period) ||
            !Number.isSafeInteger(action.offset) ||
            action.offset < 0 ||
            action.offset > MAX_INTERACTIVE_OFFSET ||
            encoded.length > MAX_INTERACTIVE_ID_LENGTH
        ) {
            throw new Error('ID de serviço interativo inválido.');
        }
        return encoded;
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

    if (value.startsWith('dmais:')) {
        const parts = value.slice('dmais:'.length).split(':');
        const [serviceId, date] = parts;
        if (
            parts.length !== 2 ||
            !validServiceIdForPrefix(serviceId, 'dmais:') ||
            !validDate(date) ||
            value.length > MAX_INTERACTIVE_ID_LENGTH
        ) {
            return null;
        }
        return { type: 'days-more', serviceId, date };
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

    if (value.startsWith('per:')) {
        const parts = value.slice('per:'.length).split(':');
        const [serviceId, date, period] = parts;
        if (
            parts.length !== 3 ||
            !validServiceIdForPrefix(serviceId, 'per:') ||
            !validDate(date) ||
            !PERIOD_CODES.has(period)
        ) {
            return null;
        }
        return {
            type: 'period',
            serviceId,
            date,
            period: period as 'm' | 't' | 'n',
        };
    }

    if (value.startsWith('hor:')) {
        const parts = value.slice('hor:'.length).split(':');
        const [serviceId, dateTime] = parts;
        if (
            parts.length !== 2 ||
            !validServiceIdForPrefix(serviceId, 'hor:') ||
            !validDateTime(dateTime)
        ) {
            return null;
        }
        return { type: 'slot', serviceId, dateTime };
    }

    if (value.startsWith('mais:')) {
        const parts = value.slice('mais:'.length).split(':');
        const [serviceId, date, period, offsetText] = parts;
        const offset = validOffset(offsetText);
        if (
            parts.length !== 4 ||
            !validServiceIdForPrefix(serviceId, 'mais:') ||
            !validDate(date) ||
            !MORE_PERIOD_CODES.has(period) ||
            offset === null
        ) {
            return null;
        }
        return {
            type: 'more',
            serviceId,
            date,
            period: period as 'm' | 't' | 'n' | 'a',
            offset,
        };
    }

    return decodeAppointmentAction(value);
}
