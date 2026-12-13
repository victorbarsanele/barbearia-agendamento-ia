import { describe, expect, it } from 'vitest';
import { renumerarUsosAgendados } from './renumerar-pacote';

const usos = (...numeros: number[]) =>
    numeros.map((numeroNoPacote) => ({
        id: `ag-${numeroNoPacote}`,
        numeroNoPacote,
    }));

function numeros(
    atuais: number[],
    anteriores: number,
    novos: number,
    total: number,
) {
    return (
        renumerarUsosAgendados(
            usos(...atuais),
            anteriores,
            novos,
            total,
        )?.map((uso) => uso.numeroNoPacote) ?? null
    );
}

describe('renumerarUsosAgendados', () => {
    it('empurra os agendamentos quando aumentam os usos anteriores', () => {
        expect(numeros([1, 2], 0, 1, 3)).toEqual([2, 3]);
    });

    it('preserva lacuna que absorve o aumento', () => {
        expect(numeros([1, 3], 0, 1, 4)).toEqual([2, 3]);
        expect(numeros([3], 0, 1, 4)).toEqual([3]);
    });

    it('desce todos pela diferença quando diminuem', () => {
        expect(numeros([2, 4], 1, 0, 4)).toEqual([1, 3]);
    });

    it('não altera nada com o mesmo valor', () => {
        expect(numeros([2, 4], 1, 1, 4)).toEqual([2, 4]);
    });

    it('ordena pelo número atual', () => {
        expect(numeros([2, 1], 0, 1, 3)).toEqual([2, 3]);
    });

    it('retorna null quando não cabe no total', () => {
        expect(numeros([1, 2, 3], 0, 1, 3)).toBeNull();
    });
});
