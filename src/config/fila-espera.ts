export interface FilaEsperaConfig {
    prazoMinutos: number;
    prazoMesmoDiaMinutos: number;
    /** Ofertas saem de `horaInicio` (inclusive) até `horaFim` (exclusive), em Brasília. */
    horaInicio: number;
    horaFim: number;
}

/** Ofertas ignoradas até a entrada sair da fila. */
export const FILA_ESPERA_MAX_IGNORADAS = 2;
export const FILA_ESPERA_MAX_ENTRADAS_ATIVAS = 3;
/** Tempo extra para o cliente escolher entre trocar e manter o horário atual. */
export const FILA_ESPERA_ESCOLHA_TROCA_MINUTOS = 10;

function lerInteiro(
    nome: string,
    padrao: number,
    minimo: number,
    maximo: number,
): number {
    const recebido = process.env[nome]?.trim();
    if (!recebido) {
        return padrao;
    }
    const valor = Number(recebido);
    if (!/^\d+$/.test(recebido) || valor < minimo || valor > maximo) {
        throw new Error(
            `${nome} inválida: informe um inteiro entre ${minimo} e ${maximo}.`,
        );
    }
    return valor;
}

export function isFilaEsperaEnabled(): boolean {
    return process.env.FILA_ESPERA_ENABLED === 'true';
}

export function getFilaEsperaConfig(): FilaEsperaConfig {
    const config = {
        prazoMinutos: lerInteiro('FILA_ESPERA_PRAZO_MINUTOS', 30, 1, 1440),
        prazoMesmoDiaMinutos: lerInteiro(
            'FILA_ESPERA_PRAZO_MESMO_DIA_MINUTOS',
            10,
            1,
            1440,
        ),
        horaInicio: lerInteiro('FILA_ESPERA_HORA_INICIO', 8, 0, 23),
        horaFim: lerInteiro('FILA_ESPERA_HORA_FIM', 21, 1, 24),
    };
    if (config.horaInicio >= config.horaFim) {
        throw new Error(
            'FILA_ESPERA_HORA_INICIO deve ser menor que FILA_ESPERA_HORA_FIM.',
        );
    }
    return config;
}

export function validarFilaEsperaConfig(): void {
    getFilaEsperaConfig();
}
