import { launchBackground } from "../../lib/netlify-jobs";

// Revisión diaria del Jefe de agentes a las 7:00 a. m. de Bogotá (12:00 UTC).
export default async () => {
  await launchBackground("supervisor-background", { daily: true });
};
export const config = { schedule: "0 12 * * *" };
