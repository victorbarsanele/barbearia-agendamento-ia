import cookie from '@fastify/cookie';
import Fastify, { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerAuthPlugin, resetRevokedTokens } from '../plugins/auth.plugin';
import {
    setFilaEsperaRepository,
    type FilaEsperaRepository,
} from '../repositories/fila-espera.repository';
import { filaEsperaRoutes } from './fila-espera.routes';

vi.mock('../repositories/agendamento.repository', () => ({}));

const repo = { listarParaPainel: vi.fn(), encerrarEntrada: vi.fn() };
let app: FastifyInstance;

async function chamar(method: 'GET' | 'DELETE', url: string, auth = true) {
    const token = app.jwt.sign({ username: 'admin', role: 'admin' });
    return app.inject({
        method,
        url,
        headers: auth ? { cookie: `token=${token}` } : {},
    });
}

beforeEach(async () => {
    vi.resetAllMocks();
    vi.stubEnv('JWT_SECRET', 'jwt-secret-teste');
    vi.stubEnv('FILA_ESPERA_ENABLED', 'true');
    resetRevokedTokens();
    setFilaEsperaRepository(repo as unknown as FilaEsperaRepository);
    repo.listarParaPainel.mockResolvedValue([
        {
            id: 'en1',
            data: new Date('2027-01-05T00:00:00.000Z'),
            periodo: 'TARDE',
            nomeCliente: 'Ana Souza',
            telefone: '5511999999999',
            criadoEm: new Date('2027-01-01T12:00:00.000Z'),
            servico: { nome: 'Corte' },
            servicoAdicional: null,
            ofertas: [],
        },
    ]);
    app = Fastify();
    await app.register(cookie);
    await app.register(registerAuthPlugin);
    await app.register(filaEsperaRoutes);
    await app.ready();
});

afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
});

describe('fila-espera routes', () => {
    it('exige autenticação', async () => {
        expect((await chamar('GET', '/fila-espera', false)).statusCode).toBe(
            401,
        );
        expect(
            (await chamar('DELETE', '/fila-espera/en1', false)).statusCode,
        ).toBe(401);
        expect(repo.encerrarEntrada).not.toHaveBeenCalled();
    });

    it('lista a fila com data local e filtro por dia', async () => {
        const response = await chamar('GET', '/fila-espera?data=2027-01-05');

        expect(response.json()).toEqual([
            expect.objectContaining({
                id: 'en1',
                data: '2027-01-05',
                servico: 'Corte',
                oferta: null,
            }),
        ]);
        expect(repo.listarParaPainel).toHaveBeenCalledWith(
            expect.any(Date),
            '2027-01-05',
        );
        expect(
            (await chamar('GET', '/fila-espera?data=ontem')).statusCode,
        ).toBe(400);
    });

    it('com a flag desligada devolve vazio sem consultar o banco', async () => {
        vi.stubEnv('FILA_ESPERA_ENABLED', '');
        expect((await chamar('GET', '/fila-espera')).json()).toEqual([]);
        expect(repo.listarParaPainel).not.toHaveBeenCalled();
    });

    it('remove da fila e responde 404 se já saiu', async () => {
        repo.encerrarEntrada.mockResolvedValueOnce(true);
        expect((await chamar('DELETE', '/fila-espera/en1')).statusCode).toBe(
            204,
        );
        expect(repo.encerrarEntrada).toHaveBeenCalledWith('en1', 'REMOVIDA');

        repo.encerrarEntrada.mockResolvedValueOnce(false);
        expect((await chamar('DELETE', '/fila-espera/en1')).statusCode).toBe(
            404,
        );
    });
});
