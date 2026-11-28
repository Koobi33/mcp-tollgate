import { trace, type Tracer } from '@opentelemetry/api';
import { BasicTracerProvider, BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import type { GatewayConfig } from './config.js';

export function initTracing(cfg: GatewayConfig['tracing']): { tracer: Tracer; shutdown(): Promise<void> } {
  if (!cfg) return { tracer: trace.getTracer('mcp-tollgate'), shutdown: async () => {} };
  const provider = new BasicTracerProvider({
    resource: resourceFromAttributes({ 'service.name': 'mcp-tollgate' }),
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({ url: cfg.otlpEndpoint, headers: cfg.headers }))],
  });
  return { tracer: provider.getTracer('mcp-tollgate'), shutdown: () => provider.shutdown() };
}
