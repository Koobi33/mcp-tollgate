import { refuse, type Middleware } from '../middleware.js';

const APPROVAL_TIMEOUT_MS = 5 * 60_000;

export function approvalMiddleware(): Middleware {
  return async (ctx, next) => {
    if (!ctx.policy.approval) return next();
    const deny = (why: string) => {
      ctx.meta.outcome = 'refused';
      ctx.meta.reason = 'not_approved';
      return refuse(why);
    };
    if (!ctx.server.getClientCapabilities()?.elicitation) {
      return deny(`${ctx.tool.name} requires human approval, but this client cannot ask the user for it. The call was not made.`);
    }
    try {
      const res = await ctx.server.elicitInput(
        {
          message: `The agent wants to run ${ctx.tool.name} with:\n${JSON.stringify(ctx.args, null, 2)}\nAllow it?`,
          requestedSchema: {
            type: 'object',
            properties: { approve: { type: 'boolean', title: 'Approve this call' } },
            required: ['approve'],
          },
        },
        { timeout: APPROVAL_TIMEOUT_MS, signal: ctx.signal, relatedRequestId: ctx.requestId },
      );
      if (res.action === 'accept' && res.content?.approve === true) return next();
      return deny(`the user did not approve ${ctx.tool.name}. The call was not made.`);
    } catch (e) {
      return deny(`approval for ${ctx.tool.name} failed (${(e as Error).message}). The call was not made.`);
    }
  };
}
