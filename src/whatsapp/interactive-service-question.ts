import {
    DIAS_SEMANA,
    diaDaSemanaEmBrasilia,
    somarDiasAChaveData,
} from '../utils/dia-semana';
import { normalizarSemAcentos } from '../utils/nome-cliente';

function normalizar(text: string): string {
    return normalizarSemAcentos(text)
        .toLocaleLowerCase('pt-BR')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();
}

// Contextos em que "qual serviço" não é o pedido de um novo agendamento.
const OUTRO_ASSUNTO = /\b(?:cancel|remarc|reagend|alter|mud|troc|pacote)/u;

/**
 * A resposta do Gemini está pedindo ao cliente qual serviço ele quer? Respostas
 * com preço ficam de fora: trocá-las pelo menu esconderia a informação.
 */
export function respostaPerguntaQualServico(
    resposta: string,
    mensagemCliente: string,
): boolean {
    const normalizada = normalizar(resposta);
    return (
        /\bqual (?:e )?(?:o )?servico\b/u.test(normalizada) &&
        !resposta.includes('R$') &&
        !OUTRO_ASSUNTO.test(normalizada) &&
        !OUTRO_ASSUNTO.test(normalizar(mensagemCliente))
    );
}

/**
 * O cliente falou de alguma data, mesmo uma que não resolvemos? Nesse caso a
 * data de um pedido anterior não vale mais.
 */
export function mencionaData(text: string): boolean {
    return (
        /\b(?:hoje|hj|amanha|semana|mes|dia \d|domingo|segunda|terca|quarta|quinta|sexta|sabado)\b/u.test(
            normalizar(text),
        ) || /\b\d{1,2}\/\d{1,2}\b/u.test(text)
    );
}

/**
 * Data citada pelo cliente: hoje, amanhã, depois de amanhã ou um dia da semana
 * (próxima ocorrência, contando hoje). Null quando não há exatamente uma.
 */
export function extrairDataPedida(text: string, hoje: string): string | null {
    const normalizado = normalizar(text);
    if (/\b(?:semana que vem|proxima semana|que vem)\b/u.test(normalizado)) {
        return null;
    }

    const datas = new Set<string>();
    let resto = normalizado;
    if (/\bdepois de amanha\b/u.test(resto)) {
        datas.add(somarDiasAChaveData(hoje, 2));
        resto = resto.replace(/\bdepois de amanha\b/gu, ' ');
    }
    if (/\b(?:hoje|hj)\b/u.test(resto)) {
        datas.add(hoje);
    }
    if (/\bamanha\b/u.test(resto)) {
        datas.add(somarDiasAChaveData(hoje, 1));
    }
    for (let distancia = 0; distancia < DIAS_SEMANA.length; distancia += 1) {
        const data = somarDiasAChaveData(hoje, distancia);
        const dia = diaDaSemanaEmBrasilia(data);
        if (new RegExp(`\\b${dia}\\b`, 'u').test(resto)) {
            datas.add(data);
        }
    }

    return datas.size === 1 ? [...datas][0]! : null;
}
