-- 1. Perfiles y sistema de créditos/roles
create table public.profiles (
  id uuid references auth.users on delete cascade primary key,
  email text,
  role text default 'free' check (role in ('founder', 'pro', 'free')),
  credits_minutes numeric default 10.0,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- Trigger automático para crear perfil al registrarse
create or replace function public.handle_new_user()
returns trigger as $$
begin
  insert into public.profiles (id, email, role, credits_minutes)
  values (new.id, new.email, 'founder', 9999); -- Cambiar default a 'free' cuando sea pública
  return new;
end;
$$ language plpgsql security definer;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- 2. Tabla principal de trabajos de audio
create table public.audio_jobs (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references auth.users on delete cascade not null,
  title text not null,
  original_path text not null,
  duration_seconds numeric,
  detected_bpm numeric,
  detected_key text,
  module text not null check (module in ('vocal_lab', 'studio_stems', 'post_prod', 'master_broadcast')),
  parameters jsonb default '{}'::jsonb,
  output_files jsonb default '{}'::jsonb,
  status text default 'queued' check (status in ('queued', 'processing', 'completed', 'failed')),
  error_message text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- 3. Seguridad RLS
alter table public.profiles enable row level security;
alter table public.audio_jobs enable row level security;

create policy "Ver propio perfil" on public.profiles
  for select using (auth.uid() = id);

create policy "Gestionar propios trabajos" on public.audio_jobs
  for all using (auth.uid() = user_id);

-- 4. Políticas de Storage para el bucket 'audio-files'
create policy "Usuarios suben sus audios"
on storage.objects for insert to authenticated
with check (bucket_id = 'audio-files' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "Usuarios leen y borran sus audios"
on storage.objects for all to authenticated
using (bucket_id = 'audio-files' and (storage.foldername(name))[1] = auth.uid()::text);