// src/hooks/useAIChat.js
import { useState, useCallback, useRef } from 'react';
import { sendToGroq, askViaServer } from '../services/aiClient';
import { onDeviceStatus, askAI } from '../services/onDeviceAI';

export function useAIChat(initialMessages = []) {
  const [messages, setMessages] = useState(Array.isArray(initialMessages) ? initialMessages : []);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const abortControllerRef = useRef(null);

  const sendMessage = useCallback(async (userContent, options = {}) => {
    if (!userContent?.trim() || isLoading) return;

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);

    const newMessages = [...messages, { role: 'user', content: userContent.trim() }];
    setMessages(newMessages);

    try {
      let aiResponse;

      // 1) ИИ на устройстве (Gemini Nano), если доступен
      let localMode = 'auto';
      try { localMode = localStorage.getItem('ld_ai_mode') || 'auto'; } catch {}
      const deviceStatus = localMode === 'cloud' ? 'unavailable' : await onDeviceStatus();
      const groqKey = import.meta.env.VITE_GROQ_API_KEY;
      if (deviceStatus !== 'unavailable') {
        const transcript = newMessages.slice(-12)
          .map(m => `${m.role === 'assistant' ? 'Ассистент' : 'Пользователь'}: ${m.content}`).join('\n');
        aiResponse = await askAI('Ты дружелюбный ассистент приложения Life Diary. Отвечай по-русски, кратко и по делу. Продолжи диалог — дай ответ ассистента.', transcript);
      } else if (groqKey) {
        try {
          aiResponse = await sendToGroq(newMessages, options);
        } catch (groqErr) {
          console.warn('[useAIChat] Groq failed, falling back to server:', groqErr.message);
          // Фолбэк: последнее сообщение пользователя через сервер
          aiResponse = await askViaServer('', userContent.trim());
        }
      } else {
        // Нет VITE_GROQ_API_KEY — сразу через сервер (там Groq + Gemini фолбэк)
        aiResponse = await askViaServer('', userContent.trim());
      }

      if (controller.signal.aborted) return;
      setMessages(prev => [...prev, { role: 'assistant', content: aiResponse }]);
    } catch (err) {
      if (err.name === 'AbortError') return;
      setError(err.message || 'Не удалось получить ответ от ИИ');
      console.error('[useAIChat] Ошибка:', err);
    } finally {
      setIsLoading(false);
      abortControllerRef.current = null;
    }
  }, [messages, isLoading]);

  const clearChat = useCallback(() => {
    setMessages([]);
    setError(null);
  }, []);

  const loadMessages = useCallback((newMessages) => {
    setMessages(Array.isArray(newMessages) ? newMessages : []);
    setError(null);
  }, []);

  return {
    messages,
    isLoading,
    error,
    sendMessage,
    clearChat,
    loadMessages,
    setMessages: loadMessages
  };
}
