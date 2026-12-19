// - the chat console, docked at the bottom centre: the conversation panel above the input bar
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { ChatAttachment } from '../../shared/chatAttachments';
import { ChatToolEvent, ChatTokenUsage } from '../../shared/types';
import { useFloatingChat, type NodeAdded, type RestoredChat } from '../hooks/useFloatingChat';
import { ConversationPanel } from './chat/ConversationPanel';
import { InputBar } from './chat/InputBar';
import type { ChatInputHandle } from './chat/ChatInput';
import { clampConsoleHeight, clampConsoleWidth, dragHeight, dragWidth } from './chat/consoleLayout';
import { isVsCodeKey } from './vscodeKeys';

interface Props {
  activeNodeId: string | null;
  model?:       string;
  effort?:      string;
  provider?:    string;
  sessionName?: string;
  postMessage:  (msg: unknown) => void;

  onDelta:           (handler: (delta: string) => void) => () => void;
  onDone:            (handler: (usage: { costUsd?: number; deltaUsd?: number }) => void) => () => void;
  onError:           (handler: (msg: string) => void) => () => void;
  onResetDone:       (handler: () => void) => () => void;
  onNodeAdded:       (handler: (added: NodeAdded) => void) => () => void;
  onHistoryRestored: (handler: (payload: RestoredChat) => void) => () => void;
  onToolEvent?:      (cb: (e: ChatToolEvent) => void) => () => void;
  onUsage?:          (cb: (u: ChatTokenUsage) => void) => () => void;
}

export function FloatingChat({
  activeNodeId, model, effort, provider, sessionName, postMessage,
  onDelta, onDone, onError, onResetDone, onNodeAdded, onHistoryRestored, onToolEvent, onUsage,
}: Props): JSX.Element {
  const chat      = useFloatingChat(postMessage);
  const inputRef  = useRef<ChatInputHandle>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [compacting, setCompacting] = useState(false);
  const [viewportW,  setViewportW]  = useState(() => window.innerWidth);
  const [viewportH,  setViewportH]  = useState(() => window.innerHeight);

  // - read at send time, so a send never uses a stale focused node
  const activeNodeIdRef = useRef(activeNodeId);
  activeNodeIdRef.current = activeNodeId;

  useEffect(() => onDelta(chat.appendDelta),               [onDelta, chat.appendDelta]);
  useEffect(() => onDone(chat.completeDelta),              [onDone, chat.completeDelta]);
  useEffect(() => onError(chat.handleError),               [onError, chat.handleError]);
  useEffect(() => onResetDone(chat.clearHistory),          [onResetDone, chat.clearHistory]);
  useEffect(() => onNodeAdded(chat.addNodeAdded),          [onNodeAdded, chat.addNodeAdded]);
  useEffect(() => onHistoryRestored(chat.restoreHistory),  [onHistoryRestored, chat.restoreHistory]);
  useEffect(() => onToolEvent?.(chat.applyTool),           [onToolEvent, chat.applyTool]);
  useEffect(() => onUsage?.(chat.applyUsage),              [onUsage, chat.applyUsage]);

  useEffect(() => {
    const on = (e: Event) => setCompacting((e as CustomEvent<boolean>).detail);
    window.addEventListener('skena:compacting', on);
    return () => window.removeEventListener('skena:compacting', on);
  }, []);

  useEffect(() => {
    const on = () => { setViewportW(window.innerWidth); setViewportH(window.innerHeight); };
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);

  const { addAttachments } = chat;
  useEffect(() => {
    const on = (e: Event) => {
      const files = (e as CustomEvent<{ path: string; name: string }[]>).detail ?? [];
      addAttachments(files.map((f): ChatAttachment => ({ kind: 'file', path: f.path, name: f.name })));
    };
    window.addEventListener('skena:chatFilesPicked', on);
    return () => window.removeEventListener('skena:chatFilesPicked', on);
  }, [addAttachments]);

  const width = clampConsoleWidth(chat.width, viewportW);
  const height = chat.height === null ? null : clampConsoleHeight(chat.height, viewportH);

  const onEdgeDown = (edge: 'left' | 'right') => (e: ReactMouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const onMove = (me: MouseEvent) => chat.setWidth(clampConsoleWidth(dragWidth(startW, me.clientX - startX, edge), window.innerWidth));
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      chat.saveUIState();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // - the conversation's top edge: it starts from the height the panel has now, dragged or fitted
  const onTopEdgeDown = (e: ReactMouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().height;
    const onMove = (me: MouseEvent) => chat.setHeight(clampConsoleHeight(dragHeight(startH, me.clientY - startY), window.innerHeight));
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      chat.saveUIState();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  const onTopEdgeReset = () => { chat.setHeight(null); chat.saveUIState(); };

  // - stable, so the turn list (memo) does not re-render every turn when the panel folds or opens
  const onCopy = useCallback((text: string) => postMessage({ type: 'writeClipboard', text }), [postMessage]);
  const onAddNote = useCallback(
    (text: string, turnKey: string) => postMessage({ type: 'floatingChatAddNote', content: text, activeNodeId: activeNodeIdRef.current, turnKey }),
    [postMessage],
  );

  const { sendMessage } = chat;
  const send = useCallback((text: string) => sendMessage(text, activeNodeIdRef.current), [sendMessage]);

  // - the keys (e.code) whose keydown went on to VS Code: their keyup goes on too, even with Ctrl released
  // - first. React Flow (useKeyPress on document) holds a key it saw go down until it sees it come up, and
  // - a held h or l keeps its Delete from matching.
  const passedRef = useRef(new Set<string>());

  // - keys stop here so CanvasView's handlers (Space, hjkl) never see typing. Alt combos and Ctrl+H / Ctrl+L
  // - must reach the window, where VS Code's keybinding forwarder listens; skena's own Alt keys are taken
  // - in capture phase.
  // - A mouse press on a button leaves the focus where it was: a focused button would keep every key
  // - from the canvas. The + menu takes the focus itself when it opens.
  return (
    <div
      className="cc-root"
      data-skena-chat="1"
      style={{ width }}
      onKeyDown={e => {
        if (isVsCodeKey(e)) passedRef.current.add(e.code);
        else if (!e.altKey) e.stopPropagation();
      }}
      onKeyUp={e => { if (!passedRef.current.delete(e.code) && !e.altKey) e.stopPropagation(); }}
      onMouseDown={e => { if ((e.target as HTMLElement).closest('button')) e.preventDefault(); }}
    >
      <div className="cc-edge cc-edge-left" title="Drag to change the width" onMouseDown={onEdgeDown('left')} />
      <div className="cc-edge cc-edge-right" title="Drag to change the width" onMouseDown={onEdgeDown('right')} />
      <ConversationPanel
        scrollRef={scrollRef}
        history={chat.history}
        streaming={chat.streaming}
        thinking={chat.thinking}
        working={chat.working}
        error={chat.error}
        compacting={compacting}
        usage={chat.usage}
        folded={chat.folded}
        height={height}
        onTopEdgeDown={onTopEdgeDown}
        onTopEdgeReset={onTopEdgeReset}
        onToggleFold={chat.toggleFolded}
        onCompact={() => postMessage({ type: 'floatingChatCompact' })}
        onReset={() => postMessage({ type: 'floatingChatReset' })}
        onCopy={onCopy}
        onAddNote={onAddNote}
      />
      <InputBar
        inputRef={inputRef}
        scrollTarget={scrollRef}
        attachments={chat.attachments}
        working={chat.working}
        model={model}
        effort={effort}
        provider={provider}
        sessionName={sessionName}
        onSend={send}
        onStop={() => postMessage({ type: 'floatingChatAbort' })}
        onPickModel={() => postMessage({ type: 'pickModel' })}
        onPickFile={() => postMessage({ type: 'floatingChatPickFiles' })}
        onAttach={chat.addAttachments}
        onRemove={chat.removeAttachment}
        onWarn={text => postMessage({ type: 'showWarning', text })}
      />
    </div>
  );
}
