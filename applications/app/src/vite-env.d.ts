/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** ais-api's base URL (https://api.aisopach.com). Empty: the app runs on its own, without sign-in. */
  readonly VITE_API_BASE?: string;
  /** The sign-in module's application id (deploy/names.env AUTH_APP_ID). */
  readonly VITE_AUTH_APPLICATION?: string;
  /** The company self sign-up joins (deploy/names.env AUTH_SIGNUP_COMPANY). */
  readonly VITE_AUTH_SIGNUP_COMPANY?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
