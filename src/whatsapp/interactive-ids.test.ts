import { describe, expect, it } from 'vitest';
import {
    decodeInteractiveAction,
    encodeInteractiveAction,
} from './interactive-ids';

describe('interactive action IDs', () => {
    it.each([
        [{ type: 'menu', action: 'agendar' }, 'menu:agendar'],
        [{ type: 'menu', action: 'meus' }, 'menu:meus'],
        [{ type: 'menu', action: 'humano' }, 'menu:humano'],
        [{ type: 'menu', action: 'outro' }, 'menu:outro'],
        [{ type: 'service', serviceId: 'c123abc' }, 'svc:c123abc'],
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
        'menu:agendar'.padEnd(201, 'x'),
        null,
        123,
    ])('rejects invalid ID %s without throwing', (id) => {
        expect(() => decodeInteractiveAction(id)).not.toThrow();
        expect(decodeInteractiveAction(id)).toBeNull();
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
