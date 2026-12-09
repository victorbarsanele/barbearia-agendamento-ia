import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_INTERACTIVE_FLOW_TTL_MS,
    getInteractiveFlowStateStore,
    InMemoryInteractiveFlowStateStore,
    setInteractiveFlowStateStore,
} from './interactive-flow-state.store';

const phone = '5511999999999';

function criar() {
    let agora = new Date('2026-12-07T12:00:00.000Z');
    const store = new InMemoryInteractiveFlowStateStore({ now: () => agora });
    return {
        store,
        avancar: (ms: number) => {
            agora = new Date(agora.getTime() + ms);
        },
    };
}

afterEach(() => {
    setInteractiveFlowStateStore(null);
    vi.unstubAllEnvs();
});

describe('InMemoryInteractiveFlowStateStore', () => {
    it('grava e lê o estado com atualizadoEm do relógio injetado', () => {
        const { store } = criar();

        store.set(phone, {
            serviceId: 'svc1',
            data: '2026-12-14',
            periodo: 'm',
            etapa: 'horario',
        });

        expect(store.get(phone)).toEqual({
            serviceId: 'svc1',
            data: '2026-12-14',
            periodo: 'm',
            etapa: 'horario',
            atualizadoEm: new Date('2026-12-07T12:00:00.000Z'),
        });
    });

    it('substitui o estado inteiro, sem herdar data e período', () => {
        const { store } = criar();
        store.set(phone, {
            serviceId: 'svc1',
            data: '2026-12-14',
            periodo: 'm',
            etapa: 'horario',
        });

        store.set(phone, { serviceId: 'svc1', etapa: 'dia' });

        const estado = store.get(phone);
        expect(estado).toMatchObject({ serviceId: 'svc1', etapa: 'dia' });
        expect(estado).not.toHaveProperty('data');
        expect(estado).not.toHaveProperty('periodo');
    });

    it('trata estado expirado como ausente e o remove na leitura', () => {
        const { store, avancar } = criar();
        store.set(phone, { serviceId: 'svc1', etapa: 'dia' });

        avancar(DEFAULT_INTERACTIVE_FLOW_TTL_MS - 1);
        expect(store.get(phone)).not.toBeNull();

        avancar(1);
        expect(store.get(phone)).toBeNull();
        expect(store.get(phone)).toBeNull();
    });

    it('renova o TTL a cada gravação', () => {
        const { store, avancar } = criar();
        store.set(phone, { serviceId: 'svc1', etapa: 'dia' });
        avancar(DEFAULT_INTERACTIVE_FLOW_TTL_MS - 1000);

        store.set(phone, { serviceId: 'svc1', etapa: 'periodo' });
        avancar(DEFAULT_INTERACTIVE_FLOW_TTL_MS - 1000);

        expect(store.get(phone)?.etapa).toBe('periodo');
    });

    it('limpa um telefone sem afetar outros', () => {
        const { store } = criar();
        store.set(phone, { serviceId: 'svc1', etapa: 'dia' });
        store.set('5511888888888', { serviceId: 'svc2', etapa: 'dia' });

        store.clear(phone);

        expect(store.get(phone)).toBeNull();
        expect(store.get('5511888888888')?.serviceId).toBe('svc2');
    });

    it('isola telefones e normaliza a chave', () => {
        const { store } = criar();
        store.set('11999999999', { serviceId: 'svc1', etapa: 'dia' });

        expect(store.get(phone)?.serviceId).toBe('svc1');
        expect(store.get('5511888888888')).toBeNull();
    });

    it('limparExpirados remove só entradas vencidas', () => {
        const { store, avancar } = criar();
        store.set(phone, { serviceId: 'svc1', etapa: 'dia' });
        avancar(DEFAULT_INTERACTIVE_FLOW_TTL_MS - 10);
        store.set('5511888888888', { serviceId: 'svc2', etapa: 'dia' });
        avancar(10);

        store.limparExpirados();

        expect(store.get(phone)).toBeNull();
        expect(store.get('5511888888888')).not.toBeNull();
    });

    it('retorna cópia, sem expor o estado interno', () => {
        const { store } = criar();
        store.set(phone, { serviceId: 'svc1', etapa: 'dia' });

        const estado = store.get(phone)!;
        estado.serviceId = 'alterado';

        expect(store.get(phone)?.serviceId).toBe('svc1');
    });

    it('rejeita ttl inválido', () => {
        expect(
            () => new InMemoryInteractiveFlowStateStore({ ttlMs: 0 }),
        ).toThrow(RangeError);
    });
});

describe('getInteractiveFlowStateStore', () => {
    it('limpeza periódica remove entradas vencidas sem leitura', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-07T12:00:00.000Z'));
        const store = getInteractiveFlowStateStore();
        store.set(phone, { serviceId: 'svc1', etapa: 'dia' });

        vi.setSystemTime(Date.now() + DEFAULT_INTERACTIVE_FLOW_TTL_MS + 1);
        vi.advanceTimersByTime(5 * 60 * 1000);

        expect(
            (store as InMemoryInteractiveFlowStateStore)['estados'].size,
        ).toBe(0);
        vi.useRealTimers();
    });

    it('usa PENDING_BOOKING_TTL_MS quando configurado', () => {
        vi.stubEnv('PENDING_BOOKING_TTL_MS', '1000');
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-07T12:00:00.000Z'));
        const store = getInteractiveFlowStateStore();
        store.set(phone, { serviceId: 'svc1', etapa: 'dia' });

        vi.setSystemTime(Date.now() + 1000);

        expect(store.get(phone)).toBeNull();
        vi.useRealTimers();
    });
});

describe('etapa data_digitada', () => {
    it('grava e lê a etapa sem data nem período', () => {
        const { store } = criar();

        store.set(phone, { serviceId: 'svc1', etapa: 'data_digitada' });

        const estado = store.get(phone);
        expect(estado).toMatchObject({
            serviceId: 'svc1',
            etapa: 'data_digitada',
        });
        expect(estado).not.toHaveProperty('data');
        expect(estado).not.toHaveProperty('periodo');
    });
});
