import { FastifyInstance } from 'fastify';
import * as filaEsperaController from '../controllers/fila-espera.controller';

export async function filaEsperaRoutes(app: FastifyInstance): Promise<void> {
    app.get(
        '/fila-espera',
        {
            schema: {
                querystring: {
                    type: 'object',
                    additionalProperties: false,
                    properties: { data: { type: 'string', format: 'date' } },
                },
            },
        },
        filaEsperaController.listar,
    );

    app.delete(
        '/fila-espera/:id',
        {
            schema: {
                params: {
                    type: 'object',
                    required: ['id'],
                    additionalProperties: false,
                    properties: { id: { type: 'string', minLength: 1 } },
                },
            },
        },
        filaEsperaController.remover,
    );
}
