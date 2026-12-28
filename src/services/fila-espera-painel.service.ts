import {
    StatusEntradaFilaEspera,
    type PeriodoFilaEspera,
} from '@prisma/client';
import { isFilaEsperaEnabled } from '../config/fila-espera';
import { AppError } from '../lib/app-error';
import { notificarFilaEspera } from '../lib/fila-espera-events';
import {
    dataDoBanco,
    getFilaEsperaRepository,
} from '../repositories/fila-espera.repository';
import { nomeDoAtendimento } from '../utils/servico-adicional';

export interface EntradaFilaPainel {
    id: string;
    data: string;
    periodo: PeriodoFilaEspera;
    nomeCliente: string;
    telefone: string;
    servico: string;
    criadoEm: Date;
    /** Vaga oferecida que ainda espera resposta do cliente. */
    oferta: { inicio: Date; expiraEm: Date } | null;
}

export async function listar(data?: string): Promise<EntradaFilaPainel[]> {
    if (!isFilaEsperaEnabled()) {
        return [];
    }
    const entradas = await getFilaEsperaRepository().listarParaPainel(
        new Date(),
        data,
    );
    return entradas.map((entrada) => ({
        id: entrada.id,
        data: dataDoBanco(entrada.data),
        periodo: entrada.periodo,
        nomeCliente: entrada.nomeCliente,
        telefone: entrada.telefone,
        servico: nomeDoAtendimento(entrada.servico, entrada.servicoAdicional),
        criadoEm: entrada.criadoEm,
        oferta: entrada.ofertas[0] ?? null,
    }));
}

export async function remover(id: string): Promise<void> {
    const removida = await getFilaEsperaRepository().encerrarEntrada(
        id,
        StatusEntradaFilaEspera.REMOVIDA,
    );
    if (!removida) {
        throw new AppError('Este cliente não está mais na fila.', 404);
    }
    notificarFilaEspera({ tipo: 'avaliar' });
}
