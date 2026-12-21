import { defineRailway, github, project, service, volume } from "railway/iac";

// Reemplaza a railway.json. Railway NO lee este archivo al desplegar: los cambios
// se aplican con `railway config plan` y luego `railway config apply`.
// Despliegue: automático desde GitHub (rama de producción) cuando cambia
// agent-runtime/**. `railway up` queda solo para emergencias.
// Las variables se administran en Railway, no aquí (managed: false).
export default defineRailway(() => {
  // Guarda la sesión de WhatsApp: si se omite, un apply borraría el volumen.
  const agentRuntimeVolume = volume("agent-runtime-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "ams", sizeMB: 500 });
  const agentRuntime = service("agent-runtime", {
    source: github("4REMi/dashboard-alphamarino", { branch: "claude/gracious-meitner-yaoz82", rootDirectory: "agent-runtime" }),
    build: { buildCommand: "npm ci && npm run build", buildEnvironment: "V3", builder: "RAILPACK", watchPatterns: ["/agent-runtime/**"] },
    start: "node dist/index.js", // sin npm: npm convierte el SIGTERM de cada deploy en error
    healthcheck: "/health",
    deploy: { restartPolicyType: "ON_FAILURE", restartPolicyMaxRetries: 10 },
    replicas: { "ams": 1 },
    volumeMounts: { "/data": agentRuntimeVolume },
  });

  return project("alphamarino-agentes", {
    variables: { managed: false },
    resources: [agentRuntime, agentRuntimeVolume],
  });
});
