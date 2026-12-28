import { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../lib/app-error';
import * as filaEsperaService from '../services/fila-espera-painel.service';

function handleError(error: unknown, reply: FastifyReply): void {
    if (error instanceof AppError) {
        void reply.status(error.statusCode).send({ message: error.message });
        return;
    }

    void reply.status(500).send({ message: 'Erro interno do servidor.' });
}

export async function listar(
    request: FastifyRequest<{ Querystring: { data?: string } }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        void reply.send(await filaEsperaService.listar(request.query.data));
    } catch (error) {
        handleError(error, reply);
    }
}

export async function remover(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
): Promise<void> {
    try {
        await filaEsperaService.remover(request.params.id);
        void reply.status(204).send();
    } catch (error) {
        handleError(error, reply);
    }
}
