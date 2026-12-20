-- What riders say held them up. The rule's own answer stays in "slow", so that
-- the two can be compared and the rule can be judged.
--
-- Each answer names a time and not a place in "slow", because that list is
-- worked out again whenever the rules change: {from, to, cause, answeredAt},
-- with times in ms and "traffic", "signal", "stop" or "other" as the cause.
alter table public.rides add column answers jsonb not null default '[]' check (jsonb_typeof(answers) = 'array');

grant update (answers) on public.rides to authenticated;
