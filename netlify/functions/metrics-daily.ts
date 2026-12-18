import { launchBackground } from "../../lib/netlify-jobs";

// Actualiza las métricas de todas las redes cada día a las 6:17 a. m. de Bogotá (11:17 UTC).
const metricsDaily = async () => {
  await launchBackground("metrics-background", {});
};
export default metricsDaily;
export const config = { schedule: "17 11 * * *" };
