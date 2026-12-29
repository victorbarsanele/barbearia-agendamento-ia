import { normalizarTelefone } from '../utils/telefone';

export const DEFAULT_INTERACTIVE_FLOW_TTL_MS = 30 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

export type EtapaFluxoInterativo =
    | 'dia'
    | 'data_digitada'
    | 'periodo'
    | 'horario'
    | 'confirmacao_troca'
    /** Entrada na fila de espera: aguarda o nome de quem não tem cadastro. */
    | 'nome_fila';
export type PeriodoFluxoInterativo = 'm' | 't' | 'n' | 'a';

export interface EstadoFluxoInterativo {
    serviceId: string;
    /** YYYY-MM-DD */
    data?: string;
    periodo?: PeriodoFluxoInterativo;
    etapa: EtapaFluxoInterativo;
    atualizadoEm: Date;
}

export type NovoEstadoFluxoInterativo = Omit<
    EstadoFluxoInterativo,
    'atualizadoEm'
>;

export interface InteractiveFlowStateStore {
    get(phone: string): EstadoFluxoInterativo | null;
    set(phone: string, estado: NovoEstadoFluxoInterativo): void;
    clear(phone: string): void;
}

interface InMemoryOptions {
    ttlMs?: number;
    now?: () => Date;
}

export class InMemoryInteractiveFlowStateStore implements InteractiveFlowStateStore {
    private readonly estados = new Map<string, EstadoFluxoInterativo>();
    private readonly ttlMs: number;
    private readonly now: () => Date;

    constructor({
        ttlMs = DEFAULT_INTERACTIVE_FLOW_TTL_MS,
        now = () => new Date(),
    }: InMemoryOptions = {}) {
        if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
            throw new RangeError('ttlMs deve ser um número positivo finito');
        }
        this.ttlMs = ttlMs;
        this.now = now;
    }

    get(phone: string): EstadoFluxoInterativo | null {
        const key = normalizarTelefone(phone);
        const estado = this.estados.get(key);
        if (!estado) {
            return null;
        }
        if (this.expirado(estado)) {
            this.estados.delete(key);
            return null;
        }
        return { ...estado, atualizadoEm: new Date(estado.atualizadoEm) };
    }

    set(phone: string, estado: NovoEstadoFluxoInterativo): void {
        const key = normalizarTelefone(phone);
        if (!key) {
            return;
        }
        this.estados.set(key, {
            serviceId: estado.serviceId,
            etapa: estado.etapa,
            ...(estado.data !== undefined ? { data: estado.data } : {}),
            ...(estado.periodo !== undefined
                ? { periodo: estado.periodo }
                : {}),
            atualizadoEm: new Date(this.now()),
        });
    }

    clear(phone: string): void {
        this.estados.delete(normalizarTelefone(phone));
    }

    limparExpirados(): void {
        for (const [key, estado] of this.estados) {
            if (this.expirado(estado)) {
                this.estados.delete(key);
            }
        }
    }

    private expirado(estado: EstadoFluxoInterativo): boolean {
        return (
            this.now().getTime() - estado.atualizadoEm.getTime() >= this.ttlMs
        );
    }
}

export function ttlConfigurado(): number {
    const configured = Number(process.env.PENDING_BOOKING_TTL_MS);
    return Number.isFinite(configured) && configured > 0
        ? configured
        : DEFAULT_INTERACTIVE_FLOW_TTL_MS;
}

let store: InteractiveFlowStateStore | null = null;
let cleanupTimer: ReturnType<typeof setInterval> | null = null;

function iniciarLimpezaPeriodica(
    instance: InMemoryInteractiveFlowStateStore,
): void {
    cleanupTimer = setInterval(
        () => instance.limparExpirados(),
        CLEANUP_INTERVAL_MS,
    );
    cleanupTimer.unref?.();
}

export function getInteractiveFlowStateStore(): InteractiveFlowStateStore {
    if (!store) {
        const instance = new InMemoryInteractiveFlowStateStore({
            ttlMs: ttlConfigurado(),
        });
        iniciarLimpezaPeriodica(instance);
        store = instance;
    }
    return store;
}

export function setInteractiveFlowStateStore(
    next: InteractiveFlowStateStore | null,
): void {
    if (cleanupTimer) {
        clearInterval(cleanupTimer);
        cleanupTimer = null;
    }
    store = next;
}
