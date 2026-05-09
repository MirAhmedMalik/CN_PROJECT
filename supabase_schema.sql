-- Schema for ChatNet

-- Create users table (Extends Supabase Auth users)
CREATE TABLE public.users (
  id uuid references auth.users on delete cascade not null primary key,
  email text not null,
  public_key text,
  status text check (status in ('online', 'offline')) default 'offline',
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

-- Enable RLS for users
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can insert their own profile."
  ON public.users FOR INSERT
  WITH CHECK (auth.uid() = id);

CREATE POLICY "Users can update their own status."
  ON public.users FOR UPDATE
  USING (auth.uid() = id);

CREATE POLICY "Authenticated users can read users."
  ON public.users FOR SELECT
  TO authenticated
  USING (true);

-- Create messages table
CREATE TABLE public.messages (
  id uuid default gen_random_uuid() primary key,
  sender_id uuid references public.users(id) on delete cascade not null,
  receiver_id uuid references public.users(id) on delete cascade not null,
  message text not null,
  timestamp timestamp with time zone default timezone('utc'::text, now()) not null
);

-- Enable RLS for messages
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can insert their own messages."
  ON public.messages FOR INSERT
  WITH CHECK (auth.uid() = sender_id);

CREATE POLICY "Users can read messages they sent or received."
  ON public.messages FOR SELECT
  USING (auth.uid() = sender_id OR auth.uid() = receiver_id);

CREATE POLICY "Users can delete their own messages."
  ON public.messages FOR DELETE
  USING (auth.uid() = sender_id);

-- Create metrics table
CREATE TABLE public.metrics (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references public.users(id) on delete cascade not null,
  latency numeric,
  jitter numeric,
  packet_loss numeric,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

ALTER TABLE public.metrics ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can insert their own metrics" ON public.metrics FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can view their own metrics" ON public.metrics FOR SELECT USING (auth.uid() = user_id);

-- Trigger to automatically create a user profile when a new user signs up in supabase auth
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger AS $$
BEGIN
  INSERT INTO public.users (id, email)
  VALUES (new.id, new.email);
  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE PROCEDURE public.handle_new_user();
