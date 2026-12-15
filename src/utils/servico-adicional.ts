import { Prisma } from '@prisma/client';
import { AppError } from '../lib/app-error';

/**
 * Serviço adicional (ex.: sobrancelha) feito dentro do tempo do serviço principal:
 * soma no preço e no nome, nunca na duração.
 */
export function validarAdicional(
    principal: { aceitaAdicional?: boolean },
    adicional: { ehAdicional?: boolean },
): void {
    if (!adicional.ehAdicional) {
        throw new AppError(
            'Este serviço não pode ser usado como adicional.',
            400,
        );
    }
    if (!principal.aceitaAdicional) {
        throw new AppError('Este serviço não aceita adicional.', 400);
    }
}

/** Sem preço em qualquer um dos dois, o total fica desconhecido. */
export function somarPrecos(
    principal: Prisma.Decimal | null,
    adicional?: { preco: Prisma.Decimal | null } | null,
): Prisma.Decimal | null {
    if (!adicional) return principal;
    if (principal === null || adicional.preco === null) return null;
    return new Prisma.Decimal(principal).plus(adicional.preco);
}

export function nomeDoAtendimento(
    principal: { nome: string },
    adicional?: { nome: string } | null,
): string {
    return adicional ? `${principal.nome} + ${adicional.nome}` : principal.nome;
}
