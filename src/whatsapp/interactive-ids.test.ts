import { describe, expect, it } from 'vitest';
import {
    agendamentoDaTroca,
    decodeInteractiveAction,
    encodeInteractiveAction,
    selecaoDeTroca,
} from './interactive-ids';

describe('interactive action IDs', () => {
    it.each([
        [{ type: 'menu', action: 'agendar' }, 'menu:agendar'],
        [{ type: 'menu', action: 'meus' }, 'menu:meus'],
        [{ type: 'menu', action: 'humano' }, 'menu:humano'],
        [{ type: 'menu', action: 'outro' }, 'menu:outro'],
        [{ type: 'menu', action: 'sobrancelha' }, 'menu:sobrancelha'],
        [{ type: 'service', serviceId: 'c123abc' }, 'svc:c123abc'],
        [{ type: 'service', serviceId: 'c1.c2' }, 'svc:c1.c2'],
        [
            { type: 'slot', serviceId: 'c1.c2', dateTime: '202612031430' },
            'hor:c1.c2:202612031430',
        ],
        [
            { type: 'day', serviceId: 'c123abc', date: '20261203' },
            'dia:c123abc:20261203',
        ],
        [
            {
                type: 'period',
                serviceId: 'c123abc',
                date: '20261203',
                period: 't',
            },
            'per:c123abc:20261203:t',
        ],
        [
            { type: 'slot', serviceId: 'c123abc', dateTime: '202612031430' },
            'hor:c123abc:202612031430',
        ],
        [
            {
                type: 'more',
                serviceId: 'c123abc',
                date: '20261203',
                period: 'a',
                offset: 16,
            },
            'mais:c123abc:20261203:a:16',
        ],
        [{ type: 'other-date', serviceId: 'c123abc' }, 'dia:outra:c123abc'],
        [{ type: 'appointment', appointmentId: 'c123abc' }, 'ag:c123abc'],
        [{ type: 'cancel-ask', appointmentId: 'c123abc' }, 'can:c123abc'],
        [
            {
                type: 'cancel-confirm',
                appointmentId: 'c123abc',
                dateTime: '202612121530',
            },
            'cok:c123abc:202612121530',
        ],
        [{ type: 'cancel-keep', appointmentId: 'c123abc' }, 'cno:c123abc'],
        [{ type: 'reschedule-start', appointmentId: 'c123' }, 'rea:c123'],
        [
            {
                type: 'reschedule-confirm',
                appointmentId: 'c123',
                from: '202612121530',
                to: '202612151000',
            },
            'rok:c123:202612121530:202612151000',
        ],
        [{ type: 'service', serviceId: 'r~c123' }, 'svc:r~c123'],
        [
            { type: 'day', serviceId: 'r~c123', date: '20261215' },
            'dia:r~c123:20261215',
        ],
        [{ type: 'other-date', serviceId: 'r~c123' }, 'dia:outra:r~c123'],
        [
            { type: 'days-more', serviceId: 'r~c123', date: '20261215' },
            'dmais:r~c123:20261215',
        ],
        [
            {
                type: 'period',
                serviceId: 'r~c123',
                date: '20261215',
                period: 'm',
            },
            'per:r~c123:20261215:m',
        ],
        [
            {
                type: 'more',
                serviceId: 'r~c123',
                date: '20261215',
                period: 'a',
                offset: 8,
            },
            'mais:r~c123:20261215:a:8',
        ],
        [
            { type: 'slot', serviceId: 'r~c123', dateTime: '202612151000' },
            'hor:r~c123:202612151000',
        ],
    ] as const)('round-trips %s', (action, encoded) => {
        expect(encodeInteractiveAction(action)).toBe(encoded);
        expect(decodeInteractiveAction(encoded)).toEqual(action);
    });

    it.each([
        '',
        'menu:',
        'menu:desconhecido',
        'menu:agendar:extra',
        'unknown:action',
        'svc:',
        'svc:has space',
        'svc:id.com.dots',
        'dia:c123:20261340',
        'dia:c123:00000101',
        'dia:c123:20260230',
        'dia:c123:2026123',
        'dia:c123:20261203:extra',
        'dia:has space:20261203',
        'dia:unknownprefix:c123:20261203',
        'per:c123:20260230:m',
        'per:c123:20261203:a',
        'hor:c123:202612032460',
        'hor:c123:202602301200',
        'hor:c123:2026120314xx',
        'mais:c123:20261203:m:nope',
        'mais:c123:20261203:m:48',
        'mais:c123:20261203:a:01',
        'dia:outra:has space',
        `dia:${'a'.repeat(188)}:20261203`,
        `dia:outra:${'a'.repeat(191)}`,
        `svc:${'a'.repeat(197)}`,
        'ag:',
        'ag:has space',
        'ag:c123:extra',
        'can:',
        'can:c123:202612121530',
        'cok:c123',
        'cok:c123:202602301200',
        'cok:c123:202612121530:extra',
        'cno:c1.c2',
        'rea:',
        'rea:c123:extra',
        'rok:c123:202612121530',
        'rok:c123:202612121530:202602301000',
        'rok:c123:202602301000:202612121530',
        'rok:c123:202612121530:202612151000:extra',
        'svc:r~',
        'svc:r~c1.c2',
        'svc:c1~c2',
        `rea:${'a'.repeat(197)}`,
        `can:${'a'.repeat(197)}`,
        'menu:agendar'.padEnd(201, 'x'),
        null,
        123,
    ])('rejects invalid ID %s without throwing', (id) => {
        expect(() => decodeInteractiveAction(id)).not.toThrow();
        expect(decodeInteractiveAction(id)).toBeNull();
    });

    it('reads the appointment only from a reschedule selection', () => {
        expect(agendamentoDaTroca(selecaoDeTroca('c123'))).toBe('c123');
        expect(agendamentoDaTroca('c123')).toBeNull();
        expect(agendamentoDaTroca('c1.c2')).toBeNull();
    });

    it('rejects invalid service IDs during encoding', () => {
        expect(() =>
            encodeInteractiveAction({ type: 'service', serviceId: 'bad id' }),
        ).toThrow('ID de serviço interativo inválido.');
    });

    it('rejects invalid dates and IDs that exceed the provider limit during encoding', () => {
        expect(() =>
            encodeInteractiveAction({
                type: 'day',
                serviceId: 'c123',
                date: '20261340',
            }),
        ).toThrow('ID de serviço interativo inválido.');
        expect(() =>
            encodeInteractiveAction({
                type: 'day',
                serviceId: 'a'.repeat(188),
                date: '20261203',
            }),
        ).toThrow('ID de serviço interativo inválido.');
        expect(() =>
            encodeInteractiveAction({
                type: 'slot',
                serviceId: 'c123',
                dateTime: '202612032460',
            }),
        ).toThrow('ID de serviço interativo inválido.');
        expect(() =>
            encodeInteractiveAction({
                type: 'period',
                serviceId: 'a'.repeat(186),
                date: '20261203',
                period: 'm',
            }),
        ).toThrow('ID de serviço interativo inválido.');
        expect(() =>
            encodeInteractiveAction({
                type: 'more',
                serviceId: 'c123',
                date: '20261203',
                period: 'a',
                offset: 48,
            }),
        ).toThrow('ID de serviço interativo inválido.');
    });
});

describe('days-more action IDs', () => {
    it('round-trips dmais IDs', () => {
        const action = {
            type: 'days-more',
            serviceId: 'c123abc',
            date: '20261218',
        } as const;

        expect(encodeInteractiveAction(action)).toBe('dmais:c123abc:20261218');
        expect(decodeInteractiveAction('dmais:c123abc:20261218')).toEqual(
            action,
        );
    });

    it.each([
        'dmais:c123abc',
        'dmais::20261218',
        'dmais:c123abc:20260231',
        'dmais:c123abc:2026121',
        'dmais:c123abc:20261218:1',
        'dmais:c1/23:20261218',
    ])('rejects malformed ID %s', (id) => {
        expect(decodeInteractiveAction(id)).toBeNull();
    });

    it('refuses to encode invalid dates and oversized IDs', () => {
        expect(() =>
            encodeInteractiveAction({
                type: 'days-more',
                serviceId: 'c123abc',
                date: '20260231',
            }),
        ).toThrow('ID de serviço interativo inválido.');
        expect(() =>
            encodeInteractiveAction({
                type: 'days-more',
                serviceId: 'a'.repeat(200),
                date: '20261218',
            }),
        ).toThrow('ID de serviço interativo inválido.');
    });

    it.each([
        [{ type: 'waitlist-days', serviceId: 'c1.c2' }, 'fila:dias:c1.c2'],
        [
            { type: 'waitlist-day', serviceId: 'r~ag1', date: '20270105' },
            'fila:dia:r~ag1:20270105',
        ],
        [
            {
                type: 'waitlist-period',
                serviceId: 'c1',
                date: '20270105',
                period: 'a',
            },
            'fila:per:c1:20270105:a',
        ],
        [
            { type: 'waitlist-swap', offerId: 'of1', appointmentId: 'ag1' },
            'fila:troca:of1:ag1',
        ],
        [{ type: 'waitlist-keep', offerId: 'of1' }, 'fila:manter:of1'],
        [{ type: 'waitlist-leave', entryId: 'en1' }, 'fila:sair:en1'],
    ] as const)('round-trips waitlist action %o', (action, id) => {
        expect(encodeInteractiveAction(action)).toBe(id);
        expect(decodeInteractiveAction(id)).toEqual(action);
    });

    it.each([
        'fila:dias:',
        'fila:dia:c1:20270231',
        'fila:per:c1:20270105:x',
        'fila:troca:of1',
        'fila:manter:of1:extra',
        'fila:outra:of1',
    ])('rejects malformed waitlist ID %s', (id) => {
        expect(decodeInteractiveAction(id)).toBeNull();
    });

    it('keeps the existing formats unchanged', () => {
        expect(decodeInteractiveAction('dia:outra:c123abc')).toEqual({
            type: 'other-date',
            serviceId: 'c123abc',
        });
        expect(decodeInteractiveAction('dia:c123abc:20261218')).toEqual({
            type: 'day',
            serviceId: 'c123abc',
            date: '20261218',
        });
        expect(decodeInteractiveAction('svc:c123abc')).toEqual({
            type: 'service',
            serviceId: 'c123abc',
        });
    });
});
