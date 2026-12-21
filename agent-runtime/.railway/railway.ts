import { defineRailway, project, service, volume } from "railway/iac";

// Reemplaza a railway.json. `railway up` NO lee este archivo: los cambios se
// aplican con `railway config plan` y luego `railway config apply`.
// Las variables se administran en Railway, no aquí (managed: false).
export default defineRailway(() => {
  // Guarda la sesión de WhatsApp: si se omite, un apply borraría el volumen.
  const agentRuntimeVolume = volume("agent-runtime-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "ams", sizeMB: 500 });
  const agentRuntime = service("agent-runtime", {
    build: { buildCommand: "npm ci && npm run build", buildEnvironment: "V3", builder: "RAILPACK" },
    start: "npm start",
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
