import os
from dotenv import load_dotenv
from supabase import create_client, Client

load_dotenv()

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_SERVICE_KEY = os.getenv("SUPABASE_SERVICE_KEY")

if not SUPABASE_URL or not SUPABASE_SERVICE_KEY:
    raise RuntimeError("Faltan SUPABASE_URL o SUPABASE_SERVICE_KEY en .env")

supabase: Client = create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)