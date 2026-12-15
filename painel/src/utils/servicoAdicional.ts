/** Serviço adicional (ex.: sobrancelha): soma no nome e no preço, não na duração. */
export function nomeDoAtendimento(agendamento: {
    servico: { nome: string };
    servicoAdicional?: { nome: string } | null;
}): string {
    const { servico, servicoAdicional } = agendamento;
    return servicoAdicional
        ? `${servico.nome} + ${servicoAdicional.nome}`
        : servico.nome;
}

export function somarPrecos(
    principal: string | null,
    adicional?: { preco: string | null } | null,
): string | null {
    if (!adicional) return principal;
    if (principal === null || adicional.preco === null) return null;
    return (Number(principal) + Number(adicional.preco)).toFixed(2);
}

/** Adicional que pode ser marcado junto do serviço escolhido. */
export function adicionalDisponivel<
    T extends {
        id: string;
        ehAdicional?: boolean;
        aceitaAdicional?: boolean;
    },
>(servicos: T[], servicoId: string): T | null {
    const principal = servicos.find((servico) => servico.id === servicoId);
    if (!principal?.aceitaAdicional || principal.ehAdicional) return null;
    return servicos.find((servico) => servico.ehAdicional) ?? null;
}
