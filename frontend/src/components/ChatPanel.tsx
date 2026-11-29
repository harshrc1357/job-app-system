"use client";

import { useState, useRef, useEffect } from "react";
import { ChatCircleDots, X, ArrowUp } from "@phosphor-icons/react";
import { apiFetch } from "@/lib/api";

interface ChatPanelProps {
  selectedDate: string;
  selectedModel: string;
  onJobChange: () => void;
}

export function ChatPanel({ selectedDate, selectedModel, onJobChange }: ChatPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [msgs, setMsgs] = useState<{ role: 'user' | 'assistant', text: string }[]>([
    { role: 'assistant', text: "👋 Hi! I can help you manage today's job applications.\n\nTry: \"Tailor all jobs today\", \"Cover letter for Google\", or \"Status of today's jobs\"" }
  ]);
  const [input, setInput] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [msgs, isTyping]);

  const handleSend = async () => {
    if (!input.trim()) return;
    const txt = input.trim();
    setInput("");
    setMsgs(prev => [...prev, { role: 'user', text: txt }]);
    setIsTyping(true);

    try {
      const res = await apiFetch("/chat", {
        method: "POST",
        body: JSON.stringify({ message: txt, date: selectedDate, model: selectedModel })
      });
      setMsgs(prev => [...prev, { role: 'assistant', text: res.response }]);
      if (res.actions?.length) {
        setTimeout(() => onJobChange(), 800);
      }
    } catch (e) {
      setMsgs(prev => [...prev, { role: 'assistant', text: "❌ Something went wrong." }]);
    } finally {
      setIsTyping(false);
    }
  };

  return (
    <>
      <button 
        onClick={() => setIsOpen(!isOpen)}
        className="fixed bottom-6 right-6 w-12 h-12 bg-white text-black rounded-full flex items-center justify-center shadow-lg hover:scale-105 transition-transform z-[1000]"
      >
        <ChatCircleDots weight="fill" size={24} />
      </button>

      {isOpen && (
        <div className="fixed bottom-24 right-6 w-[340px] max-h-[460px] bg-card/95 backdrop-blur-xl border border-border rounded-2xl shadow-2xl flex flex-col overflow-hidden z-[999] animate-in slide-in-from-bottom-5">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between bg-muted/50">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <div className="w-2 h-2 rounded-full bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.6)]" />
              AI Assistant
            </div>
            <button onClick={() => setIsOpen(false)} className="text-muted-foreground hover:text-foreground transition-colors">
              <X size={16} />
            </button>
          </div>

          <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 flex flex-col gap-3 min-h-[300px]">
            {msgs.map((m, i) => (
              <div key={i} className={`text-[13px] px-3 py-2 rounded-xl max-w-[85%] whitespace-pre-wrap ${
                m.role === 'user' 
                  ? "bg-primary text-primary-foreground self-end rounded-br-sm" 
                  : "bg-muted border border-border text-muted-foreground self-start rounded-bl-sm"
              }`}>
                {m.text}
              </div>
            ))}
            {isTyping && (
              <div className="text-[13px] px-3 py-2 rounded-xl max-w-[85%] bg-muted border border-border text-muted-foreground self-start rounded-bl-sm animate-pulse">
                Thinking...
              </div>
            )}
          </div>

          <div className="p-3 border-t border-border flex gap-2 items-end bg-muted/50">
            <textarea 
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
              placeholder="Type a command..."
              className="flex-1 bg-background border border-border rounded-lg px-3 py-2 text-[13px] outline-none focus:border-primary/50 text-foreground resize-none max-h-[80px]"
              rows={1}
            />
            <button onClick={handleSend} className="w-8 h-8 flex-shrink-0 bg-primary text-primary-foreground flex items-center justify-center rounded-md hover:bg-primary/90 transition-colors">
              <ArrowUp weight="bold" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
