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
});
