export const HOSTINGS = {
	skillhost: { name: "SkillHost", account: "12556" },
	icehost: { name: "IceHost", account: "ryneczek@minerpl.xyz" },
	ivhost: { name: "IVHost", account: "3977" },
	pshost: { name: "psHost", account: "ryneczek@minerpl.xyz" },
	pukawka: { name: "Pukawka", account: "399606 (id) lub ryneczek (login)" },
} as const;

export type Provider = keyof typeof HOSTINGS;

export const HOSTING_CHOICES = Object.entries(HOSTINGS).map(
	([value, { name }]) => ({ name, value }),
);

const normalize = (value: string) =>
	value.toLowerCase().replace(/[^a-z0-9]/g, "");

export const findProvider = (hosting: {
	hosting_id: string;
	name: string;
}): Provider | undefined =>
	(Object.keys(HOSTINGS) as Provider[]).find((provider) =>
		[hosting.hosting_id, hosting.name].some((value) =>
			[provider, `${provider}pl`].includes(normalize(value)),
		),
	);
