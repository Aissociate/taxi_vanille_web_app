-- Ticket 12/11/2026 : "enlever aux coordinateurs la possibilite de changer les
-- affectations, ou rendre l'option personnalisable".
--
-- Interrupteur global, pose depuis le back office (Parametrage > Chauffeurs) :
--   reglages_app.coordinateur_peut_remplacer = true  -> bouton "Remplacer" visible
--                                             = false -> bouton masque ET refuse en base
--
-- L'app chauffeur/coordinateur se connecte sans compte Supabase (role anon) :
-- le blocage serveur vise donc les ecritures anon sur courses. Le back office
-- (authenticated) garde tous ses droits de remplacement.

create table if not exists public.reglages_app (
  id boolean primary key default true check (id), -- une seule ligne
  coordinateur_peut_remplacer boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id)
);

insert into public.reglages_app (id) values (true) on conflict (id) do nothing;

alter table public.reglages_app enable row level security;

drop policy if exists "reglages_app lecture" on public.reglages_app;
create policy "reglages_app lecture" on public.reglages_app
  for select to anon, authenticated using (true);

drop policy if exists "reglages_app ecriture admin" on public.reglages_app;
create policy "reglages_app ecriture admin" on public.reglages_app
  for update to authenticated
  using (public.mon_role() = 'administrateur')
  with check (public.mon_role() = 'administrateur');

grant select on public.reglages_app to anon, authenticated;
grant update on public.reglages_app to authenticated;

-- Blocage serveur : meme une ancienne version de l'app (pas encore mise a jour
-- en OTA) ne peut plus remplacer quand l'interrupteur est coupe.
create or replace function public.bloquer_remplacement_coordinateur()
returns trigger
language plpgsql
-- PAS security definer : current_user doit rester le role de la requete (anon).
set search_path = public
as $$
begin
  if current_user <> 'anon' then
    return new;
  end if;
  if coalesce((select coordinateur_peut_remplacer from public.reglages_app limit 1), true) then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and new.statut_realisation = 'remplace'
     and old.statut_realisation is distinct from 'remplace' then
    raise exception 'Les remplacements par les coordinateurs sont desactives. Contactez l''exploitation.'
      using errcode = 'P0001';
  end if;

  if tg_op = 'INSERT' and coalesce(new.notes, '') like '[Remplacement]%' then
    raise exception 'Les remplacements par les coordinateurs sont desactives. Contactez l''exploitation.'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_bloquer_remplacement_coordinateur on public.courses;
create trigger trg_bloquer_remplacement_coordinateur
  before insert or update on public.courses
  for each row execute function public.bloquer_remplacement_coordinateur();
