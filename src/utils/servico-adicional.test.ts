import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
    nomeDoAtendimento,
    somarPrecos,
    validarAdicional,
} from './servico-adicional';

const preco = (valor: number) => new Prisma.Decimal(valor);

describe('servico-adicional', () => {
    it('soma o preço do adicional', () => {
        expect(
            somarPrecos(preco(45), { preco: preco(15) })?.toFixed(2),
        ).toBe('60.00');
    });

    it('mantém o preço do principal sem adicional', () => {
        expect(somarPrecos(preco(45), null)?.toFixed(2)).toBe('45.00');
    });

    it('fica sem preço quando um dos dois não tem', () => {
        expect(somarPrecos(preco(45), { preco: null })).toBeNull();
        expect(somarPrecos(null, { preco: preco(15) })).toBeNull();
    });

    it('compõe o nome', () => {
        expect(
            nomeDoAtendimento({ nome: 'Corte' }, { nome: 'Sobrancelha' }),
        ).toBe('Corte + Sobrancelha');
        expect(nomeDoAtendimento({ nome: 'Corte' })).toBe('Corte');
    });

    it('só aceita o par marcado no cadastro', () => {
        expect(() =>
            validarAdicional(
                { aceitaAdicional: true },
                { ehAdicional: true },
            ),
        ).not.toThrow();
        expect(() =>
            validarAdicional(
                { aceitaAdicional: false },
                { ehAdicional: true },
            ),
        ).toThrow('Este serviço não aceita adicional.');
        expect(() =>
            validarAdicional(
                { aceitaAdicional: true },
                { ehAdicional: false },
            ),
        ).toThrow('não pode ser usado como adicional');
    });
});
