import React, { useState, useRef, useEffect } from 'react';
import { Send, Bot, Loader2, User, ExternalLink, Phone, Camera, ImagePlus, X } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import Markdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import remarkGfm from 'remark-gfm';
import DOMPurify from 'dompurify';
import { ChatMessage, ChatImageAttachment, sendMessage } from '../lib/gemini';
import { useChatbot, defaultQuickReplies, Lead } from '../context/ChatbotContext';

function compressImageFile(file: File, maxDimension = 1024, quality = 0.78): Promise<ChatImageAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('El archivo no es una imagen válida.'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          const ratio = Math.min(maxDimension / width, maxDimension / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('No se pudo procesar la imagen.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const mimeType = 'image/jpeg';
        const dataUrl = canvas.toDataURL(mimeType, quality);
        const base64 = dataUrl.split(',')[1] || '';
        resolve({ base64, mimeType, dataUrl });
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

export default function ChatStandalone() {
  const { config, addLead, tenantId } = useChatbot();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [pendingImage, setPendingImage] = useState<ChatImageAttachment | null>(null);
  const [isProcessingImage, setIsProcessingImage] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const getWhatsAppLink = () => {
    if (config.whatsappEnabled === false) return null;
    const targetNumber = config.whatsappNumber || config.whatsappResistencia || config.whatsappPosadas || '';
    const cleanNumber = targetNumber.replace(/\D/g, '');
    if (!cleanNumber) return null;
    const msg = encodeURIComponent(config.whatsappDefaultMessage || '¡Hola! Me gustaría cotizar y consultar detalles sobre una embarcación.');
    return `https://wa.me/${cleanNumber}?text=${msg}`;
  };
  const waLink = getWhatsAppLink();

  useEffect(() => {
    if (messages.length === 0) {
      setMessages([{ role: 'model', content: config.welcomeMessage }]);
    }
  }, [config.welcomeMessage, messages.length]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) return;

    setIsProcessingImage(true);
    try {
      const compressed = await compressImageFile(file);
      setPendingImage(compressed);
    } catch (err) {
      console.error('Error al procesar imagen:', err);
    } finally {
      setIsProcessingImage(false);
    }
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLInputElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          setIsProcessingImage(true);
          try {
            const compressed = await compressImageFile(file);
            setPendingImage(compressed);
          } catch (err) {
            console.error('Error al pegar imagen:', err);
          } finally {
            setIsProcessingImage(false);
          }
          break;
        }
      }
    }
  };

  const executeSendMessage = async (rawMessage: string, imageAttachment?: ChatImageAttachment | null) => {
    const trimmed = rawMessage.trim();
    if ((!trimmed && !imageAttachment) || isLoading) return;

    const userMsg = trimmed;
    const currentHistory = [...messages];
    
    setMessages(prev => [
      ...prev,
      {
        role: 'user',
        content: userMsg,
        image: imageAttachment?.dataUrl
      }
    ]);
    setIsLoading(true);

    const allSources = config.dataSources?.map(s => `\n--- FUENTE: ${s.title} ---\n${s.content}`).join('\n') || '';
    const fullKnowledgeBase = config.knowledgeBase + '\n' + allSources;

    try {
      const result = await sendMessage(
        currentHistory, 
        userMsg, 
        config.systemPrompt, 
        fullKnowledgeBase,
        tenantId,
        config.webhookUrl,
        {
          whatsappNumber: config.whatsappNumber,
          whatsappResistencia: config.whatsappResistencia,
          whatsappPosadas: config.whatsappPosadas,
          whatsappDefaultMessage: config.whatsappDefaultMessage
        },
        imageAttachment
      );
      
      let responseText = result.text;
      const leadMatch = responseText.match(/<LEAD>([\s\S]*?)<\/LEAD>/);
      if (result.lead || leadMatch) {
        try {
          const leadData = result.lead || (leadMatch ? JSON.parse(leadMatch[1]) : {});
          if (leadData.name || leadData.nombre || leadData.email || leadData.phone || leadData.telefono) {
            const newLead: Lead = {
              id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : Date.now().toString(),
              name: leadData.name || leadData.nombre || 'Cliente Web',
              email: leadData.email || '',
              phone: leadData.phone || leadData.telefono || '',
              ubicacion: leadData.ubicacion || '',
              tiene_usado: leadData.tiene_usado || '',
              interesa_lanchaplan: leadData.interesa_lanchaplan || '',
              interes: leadData.interes || '',
              tenant_id: tenantId || 'default_tenant',
              date: new Date().toISOString(),
              conversation: [
                ...currentHistory.map(m => ({
                  role: (m.role === 'model' ? 'model' : 'user') as 'user' | 'model',
                  content: m.image ? `${m.content ? m.content + ' ' : ''}[Imagen adjunta]` : m.content
                })),
                { role: 'user' as const, content: imageAttachment ? `${userMsg ? userMsg + ' ' : ''}[Imagen adjunta]` : userMsg }
              ]
            };
            await addLead(newLead);

            if (!result.lead && config.webhookUrl) {
              try {
                fetch(config.webhookUrl, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    ...newLead,
                    interes: leadData.interes || '',
                    tenant_id: tenantId || 'default_tenant',
                    source: 'chat_standalone'
                  })
                }).catch(e => console.error("Webhook warning:", e));
              } catch (e) {}
            }
          }
        } catch (e) {
          console.error("Error parsing lead data", e);
        }
        if (leadMatch) {
          responseText = responseText.replace(/<LEAD>[\s\S]*?<\/LEAD>/, '').trim();
        }
      }

      setMessages(prev => [...prev, { role: 'model', content: responseText }]);
    } catch (err: any) {
      console.error("Chat error details:", err);
      setMessages(prev => [
        ...prev, 
        { role: 'model', content: 'Disculpa, hubo un inconveniente momentáneo de conexión al procesar tu respuesta. Por favor, intenta enviar tu mensaje nuevamente.' }
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if ((!input.trim() && !pendingImage) || isLoading || isProcessingImage) return;
    const userMsg = input;
    const imgToSend = pendingImage;
    setInput('');
    setPendingImage(null);
    await executeSendMessage(userMsg, imgToSend);
  };

  const searchParams = new URLSearchParams(window.location.search);
  const themeParam = searchParams.get('theme')?.toLowerCase();
  const isNauticaTheme = themeParam === 'nautica' || themeParam === 'dark' || (tenantId === 'RHTdvIML8DSz4HkJQVUeOucu5ih2' && themeParam !== 'light');

  const activeQuickReplies = (config.quickReplies && config.quickReplies.length > 0)
    ? config.quickReplies.filter(r => r && r.trim() !== '')
    : defaultQuickReplies;

  if (isNauticaTheme) {
    return (
      <div 
        className="w-full h-screen flex flex-col bg-[#070d17] text-[#f0f4f8] overflow-hidden shadow-2xl font-sans"
        style={{ borderRadius: '16px', border: '1px solid rgba(232, 123, 32, 0.3)' }}
      >
        {/* Header Náutica Luxury Dark */}
        <div 
          className="px-4 py-3.5 flex items-center justify-between text-white shrink-0 relative"
          style={{
            background: 'linear-gradient(135deg, #091322 0%, #102138 100%)',
            borderBottom: '1.5px solid rgba(232, 123, 32, 0.65)',
            boxShadow: '0 4px 20px rgba(0, 0, 0, 0.5), 0 0 16px rgba(232, 123, 32, 0.15)'
          }}
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-white rounded-full flex items-center justify-center shadow-md overflow-hidden border border-white/20 p-1 shrink-0">
              {config.logoUrl ? (
                <img src={config.logoUrl} alt="Logo" className="w-full h-full object-contain" />
              ) : (
                <Bot className="w-5 h-5 text-[#e87b20]" />
              )}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-sm tracking-wide text-white drop-shadow-xs">
                  {config.name || 'Asistente Virtual'}
                </h3>
                <span className="text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.2 rounded bg-[#e87b20]/25 text-[#e87b20] border border-[#e87b20]/45">
                  AI
                </span>
              </div>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_8px_#34d399]"></span>
                <p className="text-xs text-slate-300 font-medium">En línea, listo para zarpar</p>
              </div>
            </div>
          </div>
          {waLink && (
            <a
              href={waLink}
              target="_blank"
              rel="noopener noreferrer"
              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all hover:scale-105 active:scale-95 border border-emerald-400/30"
              title="Continuar por WhatsApp"
            >
              <Phone className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">WhatsApp</span>
            </a>
          )}
        </div>

        {/* Lista de Mensajes */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-[#070d17] scroll-smooth">
          <AnimatePresence initial={false}>
            {messages.map((msg, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className={`flex items-end gap-2.5 ${msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'}`}
              >
                <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 overflow-hidden shadow-sm ${
                  msg.role === 'user' 
                    ? 'bg-[#e87b20]/20 text-[#e87b20] border border-[#e87b20]/40' 
                    : 'bg-white p-0.5 border border-white/25'
                }`}>
                  {msg.role === 'user' ? (
                    <User className="w-4 h-4" />
                  ) : config.logoUrl ? (
                    <img src={config.logoUrl} alt="Logo" className="w-full h-full object-contain" />
                  ) : (
                    <Bot className="w-4 h-4 text-[#e87b20]" />
                  )}
                </div>

                <div 
                  className={`max-w-[85%] rounded-2xl p-3.5 text-sm shadow-md ${
                    msg.role === 'user' 
                      ? 'bg-gradient-to-r from-[#e87b20] to-[#d66b15] text-white rounded-br-xs shadow-orange-950/30' 
                      : 'bg-[#0f1b2d] border border-white/10 text-[#f0f4f8] rounded-bl-xs shadow-black/40'
                  }`}
                >
                  {msg.image && (
                    <div className={msg.content ? 'mb-2' : ''}>
                      <img
                        src={msg.image}
                        alt="Imagen adjunta"
                        className="max-h-56 w-auto rounded-xl object-cover border border-white/20 shadow-md"
                      />
                    </div>
                  )}
                  {msg.content && (
                    <div className={`prose prose-sm break-words max-w-none ${
                      msg.role === 'user' 
                        ? 'text-white prose-p:text-white font-medium' 
                        : 'prose-invert text-slate-100 prose-p:leading-relaxed'
                    } prose-img:rounded-xl prose-img:shadow-md prose-img:max-w-full prose-video:rounded-xl prose-video:shadow-md prose-video:max-w-full`}>
                      <Markdown 
                        rehypePlugins={[rehypeRaw]}
                        remarkPlugins={[remarkGfm]}
                        components={{
                          a: ({ href, children, ...props }) => (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (href) {
                                  window.open(href, '_blank', 'noopener,noreferrer');
                                }
                              }}
                              className="inline-flex items-center gap-1 font-semibold underline text-[#5aadcf] hover:text-[#e87b20] break-words cursor-pointer bg-white/5 hover:bg-white/10 px-2 py-0.5 rounded border border-white/15 transition-colors my-0.5"
                              {...props}
                            >
                              <span>{children}</span>
                              <ExternalLink className="w-3.5 h-3.5 inline shrink-0 opacity-80" />
                            </a>
                          )
                        }}
                      >
                        {DOMPurify.sanitize(msg.content, { 
                          ADD_TAGS: ['iframe'], 
                          ADD_ATTR: ['target', 'rel', 'allow', 'allowfullscreen', 'frameborder', 'scrolling'] 
                        })}
                      </Markdown>
                    </div>
                  )}
                </div>
              </motion.div>
            ))}

            {/* Chips de Respuestas Rápidas Náuticas */}
            {messages.length === 1 && activeQuickReplies.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="flex flex-col gap-2 pl-9 pr-2"
              >
                {activeQuickReplies.map((reply, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => executeSendMessage(reply)}
                    className="text-left px-4 py-2.5 rounded-xl text-[13px] font-medium transition-all duration-200 active:scale-[0.99] cursor-pointer flex items-center justify-between group bg-[#0d1829] border border-[#e87b20]/40 text-[#f0f4f8] hover:bg-[#e87b20]/15 hover:border-[#e87b20] hover:shadow-[0_0_15px_rgba(232,123,32,0.25)]"
                  >
                    <span>{reply}</span>
                    <span className="text-[#e87b20] opacity-0 group-hover:opacity-100 transition-opacity text-xs font-bold">→</span>
                  </button>
                ))}
              </motion.div>
            )}

            {isLoading && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="flex items-center gap-2 text-slate-400 text-xs p-2 pl-9"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#e87b20]" />
                <span>Asesor náutico escribiendo...</span>
              </motion.div>
            )}
          </AnimatePresence>

          <div ref={messagesEndRef} />
        </div>

        {/* Acceso discreto a WhatsApp (fuera del flujo de mensajes) */}
        {waLink && messages.length > 2 && (
          <div className="px-3 py-1.5 bg-[#08101d] border-t border-white/5 flex justify-center shrink-0">
            <a
              href={waLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium text-emerald-400/85 hover:text-emerald-300 bg-emerald-500/5 hover:bg-emerald-500/15 border border-emerald-500/20 hover:border-emerald-400/35 transition-all"
            >
              <Phone className="w-3 h-3 opacity-80" />
              <span>Continuar atención por WhatsApp</span>
            </a>
          </div>
        )}

        {/* Input Bar Náutica con Galería y Cámara */}
        <div className="p-3 bg-[#091322] border-t border-white/10 shrink-0">
          <input
            ref={galleryInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleImageFileChange}
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={handleImageFileChange}
          />

          {(pendingImage || isProcessingImage) && (
            <div className="mb-2.5 flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-[#0f1b2d] border border-[#e87b20]/40">
              {isProcessingImage ? (
                <div className="flex items-center gap-2 text-xs text-slate-300">
                  <Loader2 className="w-4 h-4 animate-spin text-[#e87b20]" />
                  <span>Procesando imagen...</span>
                </div>
              ) : pendingImage?.dataUrl ? (
                <>
                  <img
                    src={pendingImage.dataUrl}
                    alt="Vista previa"
                    className="w-12 h-12 rounded-lg object-cover border border-white/20 shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold text-white truncate">Foto adjunta</p>
                    <p className="text-[11px] text-slate-400">Listo para enviar con tu consulta</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPendingImage(null)}
                    className="p-1.5 rounded-lg bg-white/10 hover:bg-red-500/80 text-slate-200 hover:text-white transition-colors cursor-pointer"
                    title="Quitar imagen"
                    aria-label="Quitar imagen"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </>
              ) : null}
            </div>
          )}

          <form onSubmit={handleSend} className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => galleryInputRef.current?.click()}
              disabled={isLoading || isProcessingImage}
              className="p-2.5 rounded-xl bg-[#0f1b2d] border border-white/15 text-slate-300 hover:text-[#e87b20] hover:border-[#e87b20]/60 disabled:opacity-40 transition-all cursor-pointer shrink-0"
              title="Subir imagen"
              aria-label="Subir imagen desde el dispositivo"
            >
              <ImagePlus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              disabled={isLoading || isProcessingImage}
              className="p-2.5 rounded-xl bg-[#0f1b2d] border border-white/15 text-slate-300 hover:text-[#e87b20] hover:border-[#e87b20]/60 disabled:opacity-40 transition-all cursor-pointer shrink-0"
              title="Sacar foto con la cámara"
              aria-label="Sacar foto con la cámara"
            >
              <Camera className="w-4 h-4" />
            </button>
            <div className="relative flex-1 flex items-center">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={handlePaste}
                placeholder={pendingImage ? "Agrega un comentario o envía la foto..." : "Escribe tu consulta o adjunta una foto..."}
                className="w-full pl-3.5 pr-11 py-2.5 bg-[#0f1b2d] border border-white/15 text-white placeholder-slate-400 rounded-xl focus:outline-none focus:border-[#e87b20] focus:ring-2 focus:ring-[#e87b20]/25 transition-all text-sm shadow-inner"
                disabled={isLoading}
              />
              <button
                type="submit"
                disabled={(!input.trim() && !pendingImage) || isLoading || isProcessingImage}
                className="absolute right-1.5 p-2 rounded-lg text-white disabled:opacity-40 disabled:cursor-not-allowed transition-all hover:scale-105 active:scale-95 bg-gradient-to-r from-[#e87b20] to-[#d66b15] shadow-sm hover:shadow-orange-900/40 cursor-pointer"
                aria-label="Enviar mensaje"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-screen flex flex-col bg-white overflow-hidden shadow-lg" style={{ borderRadius: '12px', border: '1px solid #e2e8f0' }}>
      <div 
        className="p-4 flex items-center gap-3 text-white shadow-sm shrink-0"
        style={{ backgroundColor: config.primaryColor }}
      >
        <div className="w-8 h-8 bg-white/20 rounded-full flex items-center justify-center backdrop-blur-sm overflow-hidden">
          {config.logoUrl ? (
            <img src={config.logoUrl} alt="Logo" className="w-full h-full object-cover" />
          ) : (
            <Bot className="w-5 h-5 text-white" />
          )}
        </div>
        <div>
          <h3 className="font-semibold text-sm">{config.name || 'Asistente Virtual'}</h3>
          <p className="text-xs text-white/80">En línea</p>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-slate-50">
        <AnimatePresence initial={false}>
          {messages.map((msg, i) => (
            <motion.div
              key={i}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className={`flex items-end gap-2 ${msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'}`}
            >
              <div className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 overflow-hidden ${
                msg.role === 'user' ? 'bg-slate-200' : ''
              }`}
              style={msg.role === 'model' ? { backgroundColor: config.primaryColor + '20', color: config.primaryColor } : {}}
              >
                {msg.role === 'user' ? (
                  <User className="w-4 h-4 text-slate-500" />
                ) : config.logoUrl ? (
                  <img src={config.logoUrl} alt="Logo" className="w-full h-full object-cover" />
                ) : (
                  <Bot className="w-4 h-4" />
                )}
              </div>
              <div 
                className={`max-w-[80%] rounded-2xl p-3 text-sm shadow-sm ${
                  msg.role === 'user' 
                    ? 'bg-slate-800 text-white rounded-br-sm' 
                    : 'bg-white border border-slate-100 text-slate-700 rounded-bl-sm'
                }`}
              >
                {msg.image && (
                  <div className={msg.content ? 'mb-2' : ''}>
                    <img
                      src={msg.image}
                      alt="Imagen adjunta"
                      className="max-h-56 w-auto rounded-xl object-cover border border-slate-200/30 shadow-sm"
                    />
                  </div>
                )}
                {msg.content && (
                  <div className="prose prose-sm prose-p:leading-relaxed prose-pre:bg-slate-100 prose-pre:text-slate-800 break-words max-w-none prose-img:rounded-xl prose-img:shadow-md prose-img:max-w-full prose-video:rounded-xl prose-video:shadow-md prose-video:max-w-full">
                    <Markdown 
                      rehypePlugins={[rehypeRaw]}
                      remarkPlugins={[remarkGfm]}
                      components={{
                        a: ({ href, children, ...props }) => (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (href) {
                                window.open(href, '_blank', 'noopener,noreferrer');
                              }
                            }}
                            className="inline-flex items-center gap-1 font-medium underline text-blue-600 hover:text-blue-800 break-words cursor-pointer bg-blue-50/90 hover:bg-blue-100 px-2 py-0.5 rounded border border-blue-200/70 transition-colors my-0.5"
                            {...props}
                          >
                            <span>{children}</span>
                            <ExternalLink className="w-3.5 h-3.5 inline shrink-0 opacity-80" />
                          </a>
                        )
                      }}
                    >
                      {DOMPurify.sanitize(msg.content, { 
                        ADD_TAGS: ['iframe'], 
                        ADD_ATTR: ['target', 'rel', 'allow', 'allowfullscreen', 'frameborder', 'scrolling'] 
                      })}
                    </Markdown>
                  </div>
                )}
              </div>
            </motion.div>
          ))}

          {messages.length === 1 && activeQuickReplies.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="flex flex-col gap-2 pl-8 pr-4"
            >
              {activeQuickReplies.map((reply, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => executeSendMessage(reply)}
                  className="text-left px-4 py-2.5 bg-white border border-slate-200 rounded-xl text-[13px] text-slate-700 hover:bg-slate-50 transition-all shadow-2xs hover:shadow-xs active:scale-[0.99] font-medium"
                  style={{ color: config.primaryColor, borderColor: `${config.primaryColor}35` }}
                >
                  {reply}
                </button>
              ))}
            </motion.div>
          )}

          {isLoading && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="flex items-center gap-2 text-slate-400 text-sm p-2"
            >
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Escribiendo...</span>
            </motion.div>
          )}
        </AnimatePresence>
          <div ref={messagesEndRef} />
      </div>

      {waLink && messages.length > 2 && (
        <div className="px-3 py-1.5 bg-slate-50/90 border-t border-slate-100 flex justify-center shrink-0">
          <a
            href={waLink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium text-emerald-700/85 hover:text-emerald-800 bg-emerald-50/70 hover:bg-emerald-100/80 border border-emerald-200/80 transition-all"
          >
            <Phone className="w-3 h-3 opacity-80" />
            <span>Continuar atención por WhatsApp</span>
          </a>
        </div>
      )}

      <div className="p-3 bg-white border-t border-slate-100 shrink-0">
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleImageFileChange}
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={handleImageFileChange}
        />

        {(pendingImage || isProcessingImage) && (
          <div className="mb-2 flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-slate-50 border border-slate-200">
            {isProcessingImage ? (
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Procesando imagen...</span>
              </div>
            ) : pendingImage?.dataUrl ? (
              <>
                <img
                  src={pendingImage.dataUrl}
                  alt="Vista previa"
                  className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-semibold text-slate-800 truncate">Foto adjunta</p>
                  <p className="text-[11px] text-slate-500">Lista para enviar</p>
                </div>
                <button
                  type="button"
                  onClick={() => setPendingImage(null)}
                  className="p-1.5 rounded-lg bg-slate-200 hover:bg-red-500 text-slate-600 hover:text-white transition-colors"
                  title="Quitar imagen"
                  aria-label="Quitar imagen"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </>
            ) : null}
          </div>
        )}

        <form onSubmit={handleSend} className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => galleryInputRef.current?.click()}
            disabled={isLoading || isProcessingImage}
            className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-40 transition-colors shrink-0"
            title="Subir imagen"
            aria-label="Subir imagen desde el dispositivo"
          >
            <ImagePlus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => cameraInputRef.current?.click()}
            disabled={isLoading || isProcessingImage}
            className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-40 transition-colors shrink-0"
            title="Sacar foto con la cámara"
            aria-label="Sacar foto con la cámara"
          >
            <Camera className="w-4 h-4" />
          </button>
          <div className="relative flex-1 flex items-center">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={handlePaste}
              placeholder={pendingImage ? "Agrega un comentario o envía la foto..." : "Escribe tu mensaje o adjunta una foto..."}
              className="w-full pl-3.5 pr-11 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:border-transparent transition-all shadow-inner text-sm"
              style={{ '--tw-ring-color': config.primaryColor } as any}
              disabled={isLoading}
            />
            <button
              type="submit"
              disabled={(!input.trim() && !pendingImage) || isLoading || isProcessingImage}
              className="absolute right-1.5 p-2 rounded-lg text-white disabled:opacity-50 disabled:cursor-not-allowed transition-transform hover:scale-105 active:scale-95"
              style={{ backgroundColor: config.primaryColor }}
              aria-label="Enviar mensaje"
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
