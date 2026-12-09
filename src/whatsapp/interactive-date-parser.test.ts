import { describe, expect, it } from 'vitest';
import { interpretarDataDigitada } from './interactive-date-parser';

const HOJE = '2026-12-09';

describe('interpretarDataDigitada', () => {
    it.each([
        ['23/12', '2026-12-23'],
        ['23/12/2026', '2026-12-23'],
        ['23/12/26', '2026-12-23'],
        ['23-12', '2026-12-23'],
        ['23.12', '2026-12-23'],
        ['9/12', '2026-12-09'],
        ['  23/12!  ', '2026-12-23'],
        ['dia 23/12', '2026-12-23'],
        ['quero dia 23/12', '2026-12-23'],
        ['para o dia 23', '2026-12-23'],
        ['dia 23', '2026-12-23'],
        ['Dia 23.', '2026-12-23'],
        ['23', '2026-12-23'],
        ['9', '2026-12-09'],
    ])('interpreta "%s" como %s', (texto, data) => {
        expect(interpretarDataDigitada(texto, HOJE)).toEqual({
            tipo: 'data',
            data,
        });
    });

    it('resolve a virada de ano sem ano explícito', () => {
        expect(interpretarDataDigitada('5/1', HOJE)).toEqual({
            tipo: 'data',
            data: '2027-01-05',
        });
        expect(interpretarDataDigitada('5/1', '2026-12-28')).toEqual({
            tipo: 'data',
            data: '2027-01-05',
        });
        expect(interpretarDataDigitada('dia 5', HOJE)).toEqual({
            tipo: 'data',
            data: '2027-01-05',
        });
    });

    it('"dia N" pula meses sem esse dia', () => {
        expect(interpretarDataDigitada('dia 31', '2026-01-31')).toEqual({
            tipo: 'data',
            data: '2026-01-31',
        });
        expect(interpretarDataDigitada('dia 31', '2026-02-10')).toEqual({
            tipo: 'data',
            data: '2026-03-31',
        });
        expect(interpretarDataDigitada('dia 30', '2026-01-31')).toEqual({
            tipo: 'data',
            data: '2026-03-30',
        });
    });

    it('trata datas recém-passadas sem ano como passado e antigas como ano seguinte', () => {
        expect(interpretarDataDigitada('3/12', HOJE)).toEqual({
            tipo: 'passado',
        });
        expect(interpretarDataDigitada('8/11', HOJE)).toEqual({
            tipo: 'passado',
        });
        expect(interpretarDataDigitada('7/11', HOJE)).toEqual({
            tipo: 'data',
            data: '2027-11-07',
        });
    });

    it('trata ano explícito no passado como passado', () => {
        expect(interpretarDataDigitada('01/12/2026', HOJE)).toEqual({
            tipo: 'passado',
        });
        expect(interpretarDataDigitada('23/12/2025', HOJE)).toEqual({
            tipo: 'passado',
        });
    });

    it.each(['31/02', '30/02/2026', '32/12', '10/13', '0/12', '12/0', 'dia 0', 'dia 32', '00'])(
        'marca "%s" como inválida',
        (texto) => {
            expect(interpretarDataDigitada(texto, HOJE)).toEqual({
                tipo: 'invalida',
            });
        },
    );

    it('aceita 29/02 apenas em ano bissexto', () => {
        expect(interpretarDataDigitada('29/02', HOJE)).toEqual({
            tipo: 'data',
            data: '2028-02-29',
        });
        expect(interpretarDataDigitada('29/02/2027', HOJE)).toEqual({
            tipo: 'invalida',
        });
    });

    it.each([
        '',
        'oi',
        'quero cortar o cabelo',
        'amanhã',
        'segunda',
        '23 de dezembro',
        '10:30',
        '123',
        '2026',
        '1/2/3/4',
    ])('devolve null para "%s" (segue ao Gemini)', (texto) => {
        expect(interpretarDataDigitada(texto, HOJE)).toBeNull();
    });
});
