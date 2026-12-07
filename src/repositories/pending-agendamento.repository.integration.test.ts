import { afterEach, describe, expect, it } from 'vitest';
import prisma from '../lib/prisma';
import { PrismaPendingAgendamentoRepository } from './pending-agendamento.repository';

const telefoneSessao = `5519${Date.now().toString().slice(-9)}`;
const referenceTime = new Date(Date.now() + 24 * 60 * 60_000);
const atMinute = (minute: number): Date =>
    new Date(referenceTime.getTime() + minute * 60_000);

describe('PrismaPendingAgendamentoRepository', () => {
    const repository = new PrismaPendingAgendamentoRepository(prisma);
    const servicoId = 'integration-pending-service';

    afterEach(async () => {
        await prisma.rascunhoAgendamento.deleteMany({
            where: { telefoneSessao },
        });
    });

    it('consome atômico, expira e sobrescreve por telefone', async () => {
        await prisma.servico.upsert({
            where: { id: servicoId },
            create: {
                id: servicoId,
                nome: 'Serviço de integração',
                duracaoMinutos: 30,
            },
            update: {},
        });

        await repository.salvar({
            telefoneSessao,
            nomeCliente: 'João',
            telefoneCliente: telefoneSessao,
            servicoId,
            dataHoraInicio: atMinute(60),
            mensagemCriacaoId: 'integration-message-1',
            expiraEm: atMinute(10),
        });
        await repository.marcarResumoEnviado(
            telefoneSessao,
            'integration-message-1',
            atMinute(0),
        );

        const results = await Promise.all([
            repository.consumir(
                telefoneSessao,
                'integration-message-2',
                atMinute(5),
            ),
            repository.consumir(
                telefoneSessao,
                'integration-message-3',
                atMinute(5),
            ),
        ]);

        expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('obterValido lê sem consumir e ignora rascunho expirado', async () => {
        await prisma.servico.upsert({
            where: { id: servicoId },
            create: {
                id: servicoId,
                nome: 'Serviço de integração',
                duracaoMinutos: 30,
            },
            update: {},
        });

        await repository.salvar({
            telefoneSessao,
            nomeCliente: 'João',
            telefoneCliente: telefoneSessao,
            servicoId,
            dataHoraInicio: atMinute(60),
            mensagemCriacaoId: 'integration-message-read',
            expiraEm: atMinute(10),
        });

        const agora = atMinute(5);
        await repository.marcarResumoEnviado(
            telefoneSessao,
            'integration-message-read',
            agora,
        );
        await expect(
            repository.obterValido(telefoneSessao, agora),
        ).resolves.toMatchObject({
            mensagemCriacaoId: 'integration-message-read',
        });
        await expect(
            repository.obterValido(telefoneSessao, agora),
        ).resolves.toMatchObject({
            mensagemCriacaoId: 'integration-message-read',
        });
        await expect(
            repository.consumir(
                telefoneSessao,
                'integration-message-after-read',
                agora,
            ),
        ).resolves.toMatchObject({
            mensagemCriacaoId: 'integration-message-read',
        });

        await repository.salvar({
            telefoneSessao,
            nomeCliente: 'João',
            telefoneCliente: telefoneSessao,
            servicoId,
            dataHoraInicio: atMinute(60),
            mensagemCriacaoId: 'integration-message-expired',
            expiraEm: atMinute(10),
        });
        await expect(
            repository.obterValido(telefoneSessao, atMinute(10)),
        ).resolves.toBeNull();
    });

    it('invalida resumo sem apagar rascunho e impede consumo', async () => {
        await prisma.servico.upsert({
            where: { id: servicoId },
            create: {
                id: servicoId,
                nome: 'Serviço de integração',
                duracaoMinutos: 30,
            },
            update: {},
        });
        const agora = atMinute(0);
        const expiraEm = atMinute(10);
        await repository.salvar({
            telefoneSessao,
            nomeCliente: 'João',
            telefoneCliente: telefoneSessao,
            servicoId,
            dataHoraInicio: atMinute(60),
            mensagemCriacaoId: 'integration-message-invalidate',
            expiraEm,
        });
        await repository.marcarResumoEnviado(
            telefoneSessao,
            'integration-message-invalidate',
            agora,
        );

        await expect(
            repository.invalidarResumoEnviado(telefoneSessao, atMinute(1)),
        ).resolves.toBe(true);
        await expect(
            repository.obterValido(telefoneSessao, atMinute(2)),
        ).resolves.toMatchObject({ expiraEm, resumoEnviadoEm: null });
        await expect(
            repository.consumir(
                telefoneSessao,
                'integration-message-confirm',
                atMinute(2),
            ),
        ).resolves.toBeNull();
    });

    it('não restaura rascunho antigo quando outro já ocupa telefone', async () => {
        await prisma.servico.upsert({
            where: { id: servicoId },
            create: {
                id: servicoId,
                nome: 'Serviço de integração',
                duracaoMinutos: 30,
            },
            update: {},
        });
        const antigo = {
            telefoneSessao,
            nomeCliente: 'Antigo',
            telefoneCliente: telefoneSessao,
            servicoId,
            dataHoraInicio: atMinute(60),
            mensagemCriacaoId: 'integration-message-old',
            expiraEm: atMinute(10),
        };
        await repository.salvar(antigo);
        await repository.marcarResumoEnviado(
            telefoneSessao,
            antigo.mensagemCriacaoId,
            atMinute(0),
        );
        const consumido = await repository.consumir(
            telefoneSessao,
            'integration-message-confirm',
            atMinute(5),
        );
        await repository.salvar({
            ...antigo,
            nomeCliente: 'Novo',
            mensagemCriacaoId: 'integration-message-new',
        });
        await repository.marcarResumoEnviado(
            telefoneSessao,
            'integration-message-new',
            atMinute(0),
        );

        await expect(repository.restaurarSeAusente(consumido!)).resolves.toBe(
            false,
        );
        await expect(
            repository.consumir(
                telefoneSessao,
                'integration-message-next',
                atMinute(5),
            ),
        ).resolves.toMatchObject({ nomeCliente: 'Novo' });
    });

    it('reivindica somente o resumo atual e não altera um draft substituto', async () => {
        await prisma.servico.upsert({
            where: { id: servicoId },
            create: {
                id: servicoId,
                nome: 'Serviço de integração',
                duracaoMinutos: 30,
            },
            update: {},
        });
        const original = {
            telefoneSessao,
            nomeCliente: 'João',
            telefoneCliente: telefoneSessao,
            servicoId,
            dataHoraInicio: atMinute(60),
            mensagemCriacaoId: 'integration-reminder-original',
            criadoEm: atMinute(-15),
            expiraEm: atMinute(30),
        };
        await repository.salvar(original);
        await repository.marcarResumoEnviado(
            telefoneSessao,
            original.mensagemCriacaoId,
            atMinute(0),
        );

        await expect(
            repository.reivindicarLembrete(
                telefoneSessao,
                original.mensagemCriacaoId,
                atMinute(5),
            ),
        ).resolves.toBe(true);
        await expect(
            repository.reivindicarLembrete(
                telefoneSessao,
                original.mensagemCriacaoId,
                atMinute(6),
            ),
        ).resolves.toBe(false);

        await repository.salvar({
            ...original,
            nomeCliente: 'Novo',
            mensagemCriacaoId: 'integration-reminder-replacement',
        });
        await repository.marcarResumoEnviado(
            telefoneSessao,
            'integration-reminder-replacement',
            atMinute(7),
        );
        await expect(
            repository.reivindicarLembrete(
                telefoneSessao,
                original.mensagemCriacaoId,
                atMinute(8),
            ),
        ).resolves.toBe(false);
        await expect(
            repository.obterValido(telefoneSessao, atMinute(8)),
        ).resolves.toMatchObject({
            mensagemCriacaoId: 'integration-reminder-replacement',
            lembreteEnviadoEm: null,
            resumoEnviadoEm: atMinute(7),
        });
    });

    it('conclui o claim sem reenviar quando o resumo está invalidado', async () => {
        await prisma.servico.upsert({
            where: { id: servicoId },
            create: {
                id: servicoId,
                nome: 'Serviço de integração',
                duracaoMinutos: 30,
            },
            update: {},
        });
        await repository.salvar({
            telefoneSessao,
            nomeCliente: 'João',
            telefoneCliente: telefoneSessao,
            servicoId,
            dataHoraInicio: atMinute(60),
            mensagemCriacaoId: 'integration-reminder-invalidated',
            criadoEm: atMinute(-15),
            expiraEm: atMinute(30),
        });
        await repository.marcarResumoEnviado(
            telefoneSessao,
            'integration-reminder-invalidated',
            atMinute(0),
        );
        await repository.invalidarResumoEnviado(telefoneSessao, atMinute(1));

        await expect(
            repository.reivindicarLembrete(
                telefoneSessao,
                'integration-reminder-invalidated',
                atMinute(5),
            ),
        ).resolves.toBe(false);
        await expect(
            repository.obterValido(telefoneSessao, atMinute(5)),
        ).resolves.toMatchObject({
            lembreteEnviadoEm: atMinute(5),
            resumoEnviadoEm: null,
        });
        await expect(
            repository.reivindicarLembrete(
                telefoneSessao,
                'integration-reminder-invalidated',
                atMinute(6),
            ),
        ).resolves.toBe(false);
        await expect(
            repository.obterValido(telefoneSessao, atMinute(6)),
        ).resolves.toMatchObject({ lembreteEnviadoEm: atMinute(5) });
    });
});
