import type { IdentidadeBarbeiro } from '../utils/barbeiro-identidade';
import { normalizarSemAcentos } from '../utils/nome-cliente';

const MAX_GREETING_WORDS = 12;

const OPENINGS = [
    'oi',
    'ola',
    'oie',
    'opa',
    'eai',
    'e ai',
    'eae',
    'e ae',
    'salve',
    'fala',
    'hey',
    'hello',
    'bom dia',
    'boa tarde',
    'boa noite',
];

// Sozinhos não abrem o menu: costumam ser um "ok" em resposta ao bot.
const COMPLEMENTS = [
    'tudo bem',
    'tudo bom',
    'td bem',
    'td bom',
    'tudo certo',
    'tudo joia',
    'tudo tranquilo',
    'beleza',
    'blz',
    'suave',
    'de boa',
    'como vai',
    'como voce esta',
    'como voce ta',
    'como vc esta',
    'como vc ta',
    'como ta',
];

const VOCATIVES = [
    'barbeiro',
    'mano',
    'cara',
    'amigo',
    'parceiro',
    'chefe',
    'irmao',
    'mestre',
    'pessoal',
    'galera',
];

interface GreetingBlock {
    words: string[];
    isOpening: boolean;
}

// Letras repetidas são reduzidas nos dois lados da comparação ("oii", "diaaa").
function normalizeWords(value: string): string[] {
    return (
        normalizarSemAcentos(value)
            .toLocaleLowerCase('pt-BR')
            .match(/[\p{L}\p{N}]+/gu) ?? []
    ).map((word) => word.replace(/(\p{L})\1+/gu, '$1'));
}

function toBlocks(phrases: string[], isOpening: boolean): GreetingBlock[] {
    return phrases
        .map((phrase) => ({ words: normalizeWords(phrase), isOpening }))
        .filter((block) => block.words.length > 0);
}

export function detectarSaudacaoPura(
    message: string,
    identidade: IdentidadeBarbeiro | null = null,
): boolean {
    const words = normalizeWords(message);
    if (
        words.length === 0 ||
        words.length > MAX_GREETING_WORDS ||
        words.some((word) => /\p{N}/u.test(word))
    ) {
        return false;
    }

    const blocks = [
        ...toBlocks(OPENINGS, true),
        ...toBlocks(COMPLEMENTS, false),
        ...toBlocks(VOCATIVES, false),
        ...toBlocks(identidade?.nomesAceitos ?? [], false),
    ].sort((left, right) => right.words.length - left.words.length);

    let position = 0;
    let hasOpening = false;
    while (position < words.length) {
        const match = blocks.find((block) =>
            block.words.every(
                (word, index) => words[position + index] === word,
            ),
        );
        if (!match) {
            return false;
        }
        hasOpening ||= match.isOpening;
        position += match.words.length;
    }
    return hasOpening;
}
