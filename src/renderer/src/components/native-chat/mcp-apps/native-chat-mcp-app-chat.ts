import { createContext, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { completeNativeChatStructuredUserAction } from '../composer/submit/native-chat-structured-user-action'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'

export type NativeChatMcpAppChat = {
  /** Sends text as the person's next message, queued as the composer would; false when nothing was taken. */
  send: (text: string) => Promise<boolean>
  /** The chat waits on the person's answer, which a full-screen app would cover. */
  awaitingUser: boolean
}

export const NativeChatMcpAppChatContext = createContext<NativeChatMcpAppChat | null>(null)

/** Null without a transport: a chat that can't send, such as a resolved one, offers its apps nothing. */
export function useNativeChatMcpAppChat(
  transport: NativeChatStructuredComposerTransport | undefined,
  agent: AgentType,
  hostWork: { actionablePromptIds?: readonly string[] } | null | undefined
): NativeChatMcpAppChat | null {
  const latest = useRef({ transport, agent })
  useLayoutEffect(() => {
    latest.current = { transport, agent }
  }, [agent, transport])
  const send = useCallback(async (text: string) => {
    const { transport, agent } = latest.current
    if (!transport) {
      return false
    }
    // The composer's draft is the person's own; this message never came from it.
    const admission = await transport.send(text, [], { callerKeepsText: true })
    if (admission !== false) {
      completeNativeChatStructuredUserAction(
        agent,
        transport,
        admission === true ? transport.onSubmitted : undefined
      )
    }
    return admission !== false
  }, [])
  const awaitingUser = (hostWork?.actionablePromptIds?.length ?? 0) > 0
  const sends = transport !== undefined
  return useMemo(() => (sends ? { send, awaitingUser } : null), [awaitingUser, send, sends])
}
