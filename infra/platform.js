import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { alertSettings } from "./alert-settings";

export const proxy =
  "nginx:1.28-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236";
export const config = readFileSync(
  new URL("./nginx.conf", import.meta.url),
  "utf8"
);
const configName = `routing-${createHash("sha256").update(config).digest("hex").slice(0, 12)}`;
const zoneKey = "topology.kubernetes.io/zone";
const digestPattern = /^sha256:[0-9a-f]{64}$/;

export function releaseId(env) {
  const images = [env.CONTROL_DIGEST, env.REALTIME_DIGEST, env.WORKERS_DIGEST];
  if (!images.every((v) => digestPattern.test(v))) {
    throw new Error("Supply all three image digests");
  }
  const settings = alertSettings(env);
  const inputs = [...images, proxy, configName];
  if (settings.LIVE_ALERT_MODE === "grouped") {
    inputs.push(JSON.stringify(settings));
  }
  return createHash("sha256").update(inputs.join("/")).digest("hex");
}

function pod(service, digest) {
  const edge = service === "edge";
  if (!(edge || digestPattern.test(digest))) {
    throw new Error(`Missing or invalid image digest for ${service}`);
  }
  return {
    automountServiceAccountToken: false,
    enableServiceLinks: false,
    imagePullSecrets: [{ name: "ghcr" }],
    terminationGracePeriodSeconds: 90,
    securityContext: {
      runAsNonRoot: true,
      runAsUser: edge ? 101 : 1000,
      seccompProfile: { type: "RuntimeDefault" },
    },
    containers: [
      {
        name: service,
        image: edge
          ? proxy
          : `ghcr.io/singularityworks-xyz/larity/${service}@${digest}`,
        securityContext: {
          allowPrivilegeEscalation: false,
          capabilities: { drop: ["ALL"] },
        },
        resources: {
          requests: {
            cpu: edge ? "250m" : "1",
            memory: edge ? "128Mi" : "1Gi",
          },
          limits: { memory: edge ? "512Mi" : "4Gi" },
        },
        ...(edge
          ? {
              command: ["nginx", "-g", "daemon off;"],
              volumeMounts: [
                {
                  name: "config",
                  mountPath: "/etc/nginx/nginx.conf",
                  subPath: "nginx.conf",
                  readOnly: true,
                },
              ],
            }
          : { envFrom: [{ secretRef: { name: `larity-${service}` } }] }),
        ...(service === "control"
          ? {
              workingDir: "/app/apps/control",
              command: ["bun", "run", "start"],
            }
          : {}),
      },
    ],
    ...(edge
      ? { volumes: [{ name: "config", configMap: { name: configName } }] }
      : {}),
  };
}

export function render(action, env) {
  const items = [];
  if (action === "migrate") {
    const spec = pod("control", env.CONTROL_DIGEST);
    Object.assign(spec.containers[0], {
      workingDir: "/app/packages/db",
      command: ["bun", "run", "deploy"],
      envFrom: [{ secretRef: { name: "larity-migration" } }],
    });
    return {
      apiVersion: "batch/v1",
      kind: "Job",
      metadata: { name: `migrate-${env.CONTROL_DIGEST.slice(7, 19)}` },
      spec: {
        backoffLimit: 1,
        activeDeadlineSeconds: 600,
        template: { spec: { ...spec, restartPolicy: "Never" } },
      },
    };
  }
  if (!["shared", "realtime-a", "realtime-b", "realtime-c"].includes(action)) {
    throw new Error("Expected migrate, shared or one realtime slot");
  }
  items.push({
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: configName },
    immutable: true,
    data: { "nginx.conf": config },
  });
  function deploy(service, port, zone) {
    const name = zone ? `realtime-${zone}` : service;
    const labels = { app: name, service };
    const selector = { matchLabels: { app: name } };
    const spec = pod(service, env[`${service.toUpperCase()}_DIGEST`]);
    if (service !== "edge") {
      const settings = alertSettings(env);
      if (service === "control") {
        settings.LARITY_RELEASE = releaseId(env);
      }
      spec.containers[0].env = Object.entries(settings).map(([key, value]) => ({
        name: key,
        value,
      }));
    }
    if (zone) {
      spec.nodeSelector = { [zoneKey]: `asia-south1-${zone}` };
    } else {
      spec.topologySpreadConstraints = [
        {
          maxSkew: 1,
          topologyKey: zoneKey,
          whenUnsatisfiable: "DoNotSchedule",
          labelSelector: selector,
        },
      ];
    }
    spec.containers[0].readinessProbe = {
      httpGet: { path: "/health", port },
      periodSeconds: 5,
      timeoutSeconds: 3,
    };
    if (service !== "workers") {
      items.push({
        apiVersion: "v1",
        kind: "Service",
        metadata: { name },
        spec: { selector: selector.matchLabels, ports: [{ port }] },
      });
    }
    items.push({
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name },
      spec: {
        replicas: zone ? 1 : 3,
        selector,
        strategy: zone
          ? { type: "Recreate" }
          : {
              type: "RollingUpdate",
              rollingUpdate: { maxUnavailable: 0, maxSurge: 1 },
            },
        template: { metadata: { labels }, spec },
      },
    });
  }
  for (const zone of ["a", "b", "c"]) {
    deploy("realtime", 9001, zone);
  }
  deploy("control", 3000);
  deploy("workers", 8080);
  deploy("edge", 8080);
  for (const service of ["realtime", "control", "workers", "edge"]) {
    items.push({
      apiVersion: "policy/v1",
      kind: "PodDisruptionBudget",
      metadata: { name: service },
      spec: { minAvailable: 2, selector: { matchLabels: { service } } },
    });
  }
  return {
    apiVersion: "v1",
    kind: "List",
    items: items.filter((item) => {
      const slot = item.metadata.name.startsWith("realtime-");
      return action === "shared" ? !slot : item.metadata.name === action;
    }),
  };
}
if (import.meta.main) {
  console.log(JSON.stringify(render(process.argv[2], process.env), null, 2));
}
