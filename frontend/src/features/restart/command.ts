/**
 * The one command that restarts finpanel for every case: it recreates the api and the worker,
 * so a changed .env or key file is read, starts a stopped api and replaces one that never
 * exited. Its own module, so Admin shows it without loading the restarting page.
 */
export const RESTART_COMMAND =
  "docker compose up -d --force-recreate api worker";
