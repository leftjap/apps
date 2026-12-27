import { createHandler, createSupabaseStore } from './handler.ts';

const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const store = createSupabaseStore(supabaseUrl, serviceKey);

const handler = createHandler({
  store,
  env: {
    PA_ACCESS_PIN: Deno.env.get('PA_ACCESS_PIN'),
    PA_TOKEN_SECRET: Deno.env.get('PA_TOKEN_SECRET'),
    GEMINI_API_KEY: Deno.env.get('GEMINI_API_KEY'),
    GEMINI_MODEL_PRO: Deno.env.get('GEMINI_MODEL_PRO'),
    GEMINI_MODEL_FLASH: Deno.env.get('GEMINI_MODEL_FLASH'),
    GEMINI_THINKING_LEVEL: Deno.env.get('GEMINI_THINKING_LEVEL'),
    GEMINI_THINKING_BUDGET: Deno.env.get('GEMINI_THINKING_BUDGET'),
    AZURE_SPEECH_KEY: Deno.env.get('AZURE_SPEECH_KEY'),
    AZURE_SPEECH_REGION: Deno.env.get('AZURE_SPEECH_REGION'),
    PA_FINE_PRON_MED_THRESHOLD: Deno.env.get('PA_FINE_PRON_MED_THRESHOLD'),
    PA_EXTRA_ORIGINS: Deno.env.get('PA_EXTRA_ORIGINS'),
  },
});

Deno.serve(handler);
