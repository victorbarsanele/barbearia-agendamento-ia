import { describe, expect, it } from 'vitest';
import { detectarSaudacaoPura } from './interactive-greeting';
import type { IdentidadeBarbeiro } from '../utils/barbeiro-identidade';

const identidade: IdentidadeBarbeiro = {
    nome: 'Leonardo Almeida',
    nomesAceitos: ['Leonardo Almeida', 'Leonardo', 'Leo'],
};

describe('detectarSaudacaoPura', () => {
    it.each([
        'oi',
        'bom dia',
        'boa tarde',
        'oi leo',
        'opa',
        'oi, tudo bem?',
        'Oii, bom diaaa!',
        'opa leo, beleza?',
        'bom dia Leonardo Almeida',
        'oi 😀 tudo bem',
        'boa tarde, como vai?',
        'e aí mano, tudo certo?',
        'Olá, boa noite! Como você está?',
    ])('accepts %s', (text) => {
        expect(detectarSaudacaoPura(text, identidade)).toBe(true);
    });

    it.each([
        'oi, quero cortar',
        'oi tem horário amanhã?',
        '?',
        'bom dia, quero marcar',
        'oi 123',
        'leo',
        'oi, quero agendar',
        'oi, quero ver meus horários',
        'oi, quero falar com o leo',
        'oi, quanto custa a barba?',
        'tudo bem',
        'beleza',
        'oi oi oi oi oi oi oi oi oi oi oi oi oi',
    ])('rejects %s', (text) => {
        expect(detectarSaudacaoPura(text, identidade)).toBe(false);
    });

    it('accepts normalized punctuation and accents but tolerates no unknown words', () => {
        expect(detectarSaudacaoPura('ÓLA!!!')).toBe(true);
        expect(detectarSaudacaoPura('oi, LÉO!', identidade)).toBe(true);
        expect(detectarSaudacaoPura('oi leo preço', identidade)).toBe(false);
    });
});
