'use client'

import NextImage from 'next/image';
import React from 'react'
import { useState, useRef, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { readProject, projectUrl, type Project } from '@/lib/project-stream'
import { FirestoreSync } from '@/lib/firestore-sync'
import { readDocumentCopy } from '@/lib/script-copy'
import AgentThinkingPanel from '@/components/AgentThinkingPanel'

interface Listing { id: string; title: string; targetDuration: number; createdAt: string }
interface Clip { title: string; description: string; thumbnail: string }

const promptLimit = 20000
const sizeWarning = 'Shorten your prompt to 20,000 characters or fewer.'

export default function Home() {
  const router = useRouter()
  const [prompt, setPrompt] = useState('')
  const [mcpServer, setMcpServer] = useState('youtube')
  const [targetDuration, setTargetDuration] = useState(1500)
  const [searchEnabled, setSearchEnabled] = useState(true)
  const promptInput = useRef<HTMLTextAreaElement>(null)
  const scriptPicker = useRef<HTMLInputElement>(null)
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState('')
  const [copyError, setCopyError] = useState('')
  const [loadImages, setLoadImages] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [testMode, setTestMode] = useState(false)
  const [pastProjects, setPastProjects] = useState<Listing[]>([])
  const [projectListState, setProjectListState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [notice, setNotice] = useState('')
  const [download, setDownload] = useState<Project | null>(null)
  const generation = useRef<AbortController | null>(null)
  const recordRequest = useRef<AbortController | null>(null)
  const [showNewProject, setShowNewProject] = useState(true)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [useAdvancedGeneration, setUseAdvancedGeneration] = useState(false)
  
  const testModePrompt = `I want to create a video about the evolution of humanoid robots from science fiction to economic revolution. The video should explore the history from early mechanical automatons to modern AI-powered humanoids like NVIDIA's Project GR00T and Tesla's Optimus. I'd like to cover key milestones, breakthrough technologies, and analyze the profound impact on the global economy, job markets, and society as we transition into an era where humanoid robots become commonplace.`
  const [results, setResults] = useState<Clip[]>([])
  const [isRecording, setIsRecording] = useState(false)
  const [requestingMicrophone, setRequestingMicrophone] = useState(false)
  const [isTranscribing, setIsTranscribing] = useState(false)
  const [audioLevel, setAudioLevel] = useState(0)
  const [isEnhancing, setIsEnhancing] = useState(false)
  const [showAgentPanel, setShowAgentPanel] = useState(false)
  const [agentSessionId, setAgentSessionId] = useState<string | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const audioContextRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const animationFrameRef = useRef<number | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const recordingStartTimeRef = useRef<number | null>(null)
  const busy = importing || isLoading || requestingMicrophone || isRecording || isTranscribing || isEnhancing

  const handleSubmit = async () => {
    if (!prompt.trim() || generation.current || recordRequest.current || busy) return
    if (prompt.trim().length > promptLimit) {
      setNotice(sizeWarning)
      return
    }
    const controller = new AbortController()
    generation.current = controller
    setNotice('')
    setDownload(null)
    setIsLoading(true)
    setResults([])
    try {
      const sessionId = crypto.randomUUID()
      setAgentSessionId(sessionId)
      setShowAgentPanel(true)
      const endpoint = useAdvancedGeneration 
        ? '/api/ai/generate-advanced-script'
        : '/api/ai/explore-topic-agents';
        
      const response = await fetch(endpoint, {
        signal: controller.signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          mcpServer,
          targetDuration,
          searchEnabled,
          testMode,
          sessionId,
        }),
      })

      const project = await readProject(response, video => {
        if (typeof video.title !== 'string') return
        const title = video.title
        const description = typeof video.description === 'string' ? video.description : ''
        const thumbnail = typeof video.thumbnail === 'string' && video.thumbnail.startsWith('https://') ? video.thumbnail : ''
        setResults(previous => [...previous, { title, description, thumbnail }])
      })
      if (controller.signal.aborted) return
      try {
        router.push(projectUrl(project))
      } catch {
        setDownload(project)
        setNotice('The generated script could not be stored in this tab. Download it before leaving.')
      }
    } catch {
      if (!controller.signal.aborted) setNotice('Could not complete the script. Your prompt is still here.')
    } finally {
      if (generation.current === controller) generation.current = null
      setShowAgentPanel(false)
      setIsLoading(false)
    }
  }

  const downloadResult = () => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify(download, null, 2)], { type: 'application/json' }))
    link.download = 'scribe-result.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }

  const openCopy = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || busy) return
    setCopyError('')
    setImporting(true)
    try {
      const copy = await readDocumentCopy(file, loadImages)
      if (prompt && !confirm('Leave this prompt and open the copy in a new draft?')) return
      try {
        router.push(projectUrl(copy))
      } catch {
        setCopyError('This tab could not store a new draft. Keep your file and check browser storage.')
      }
    } catch (error) {
      setCopyError(error instanceof Error ? error.message : 'Could not open this copy.')
    } finally {
      setImporting(false)
      setLoadImages(false)
    }
  }

  const insertScripts = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.currentTarget.files || [])
    e.currentTarget.value = ''
    if (!files.length || busy) return
    setImportError('')
    setImporting(true)
    let inserted = false
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true })
      let next = prompt
      for (const file of files) {
        if (!/\.(txt|md)$/i.test(file.name)) {
          setImportError('Choose .txt or .md files. No text was inserted.')
          return
        }
        // Bound each read before decoding. The server limit counts UTF-16 code units.
        if (file.size > promptLimit * 4) {
          setImportError('No text was inserted. The combined prompt must fit within 20,000 characters.')
          return
        }
        const text = decoder.decode(await file.arrayBuffer()).replace(/\r\n?/g, '\n')
        if (!text.trim() || text.includes('\0')) {
          setImportError('Choose non-empty text files. No text was inserted.')
          return
        }
        next = next ? next + '\n\n' + text : text
        if (next.length > promptLimit) {
          setImportError('No text was inserted. The combined prompt must fit within 20,000 characters.')
          return
        }
      }
      // Commit the entire selection together. Only the editable text enters the prompt.
      setPrompt(next)
      inserted = true
    } catch {
      setImportError('Could not read the selection as UTF-8 text. No text was inserted.')
    } finally {
      setImporting(false)
      requestAnimationFrame(() => {
        if (inserted) promptInput.current?.focus()
        else scriptPicker.current?.focus()
      })
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if (!e.repeat) handleSubmit()
    }
  }

  const visualizeAudio = () => {
    if (!analyserRef.current) {
      return
    }
    
    const dataArray = new Uint8Array(analyserRef.current.frequencyBinCount)
    analyserRef.current.getByteFrequencyData(dataArray)
    
    // Focus on voice frequency range (85-255 Hz and 500-2000 Hz)
    let maxValue = 0
    let sum = 0
    let count = 0
    
    // Sample the frequency bins that correspond to human voice
    for (let i = 10; i < 100; i++) {
      if (dataArray[i] > maxValue) {
        maxValue = dataArray[i]
      }
      sum += dataArray[i]
      count++
    }
    
    // Calculate average and normalize
    const average = sum / count
    
    // Use combination of max and average for better response
    const combinedLevel = (maxValue * 0.7 + average * 0.3) / 255
    
    // Apply logarithmic scaling for better perception
    const logLevel = Math.log10(1 + combinedLevel * 9) // log10(1 to 10)
    
    // Amplify and smooth
    const amplifiedLevel = Math.min(1, logLevel * 2.5)
    
    // Apply smoothing to reduce jitter
    setAudioLevel(previous => previous * 0.7 + amplifiedLevel * 0.3)
    
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      animationFrameRef.current = requestAnimationFrame(visualizeAudio)
    } else {
      setAudioLevel(0)
    }
  }

  // Function to clean up transcribed text
  const enhanceTranscription = (text: string): string => {
    // Remove common filler words and clean up
    let enhanced = text
    
    // Remove filler words
    const fillerWords = ['uh', 'um', 'euh', 'eh', 'ah', 'uhm', 'umm', 'hmm', 'huh', 'like', 'you know']
    fillerWords.forEach(filler => {
      const regex = new RegExp(`\\b${filler}\\b`, 'gi')
      enhanced = enhanced.replace(regex, '')
    })
    
    // Clean up multiple spaces
    enhanced = enhanced.replace(/\s+/g, ' ').trim()
    
    // Fix punctuation spacing
    enhanced = enhanced.replace(/\s+([.,!?;:])/g, '$1')
    enhanced = enhanced.replace(/([.,!?;:])\s*/g, '$1 ')
    
    // Capitalize first letter
    enhanced = enhanced.charAt(0).toUpperCase() + enhanced.slice(1)
    
    // Remove trailing spaces
    enhanced = enhanced.trim()
    
    return enhanced
  }

  // Enhanced context cleaning using AI
  const enhanceContext = async () => {
    if (!prompt.trim() || testMode || busy || recordRequest.current) return

    setIsEnhancing(true)
    try {
      const response = await fetch('/api/ai/enhance-context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: prompt }),
      })

      if (response.ok) {
        const data = await response.json()

        if (data.enhancedText) {
          setPrompt(data.enhancedText)
        }
      } else {

        // Fallback to basic enhancement
        const enhanced = enhanceTranscription(prompt)
        setPrompt(enhanced)
      }
    } catch {

      // Fallback to basic enhancement
      const enhanced = enhanceTranscription(prompt)
      setPrompt(enhanced)
    } finally {
      setTimeout(() => {
        setIsEnhancing(false)
      }, 500) // Keep animation visible for a moment after completion
    }
  }

  function releaseMicrophone() {
    if (animationFrameRef.current !== null) cancelAnimationFrame(animationFrameRef.current)
    animationFrameRef.current = null
    streamRef.current?.getTracks().forEach(track => track.stop())
    streamRef.current = null
    const context = audioContextRef.current
    if (context && context.state !== 'closed') void context.close().catch(() => undefined)
    audioContextRef.current = null
    analyserRef.current = null
    mediaRecorderRef.current = null
  }

  const startRecording = async () => {
    if (testMode || recordRequest.current || generation.current || busy) return
    const request = new AbortController()
    recordRequest.current = request
    setRequestingMicrophone(true)
    setNotice('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (request.signal.aborted) {
        stream.getTracks().forEach(track => track.stop())
        return
      }
      streamRef.current = stream
      const recorder = new MediaRecorder(stream)
      mediaRecorderRef.current = recorder
      chunksRef.current = []
      const context = new AudioContext()
      audioContextRef.current = context
      analyserRef.current = context.createAnalyser()
      context.createMediaStreamSource(stream).connect(analyserRef.current)
      recorder.ondataavailable = event => {
        if (event.data.size) chunksRef.current.push(event.data)
      }
      recorder.onstop = async () => {
        const duration = Date.now() - (recordingStartTimeRef.current || Date.now())
        releaseMicrophone()
        if (request.signal.aborted) return
        setIsRecording(false)
        setAudioLevel(0)
        try {
          if (!chunksRef.current.length || duration < 200) return
          setIsTranscribing(true)
          const type = recorder.mimeType || chunksRef.current[0].type
          const audio = new Blob(chunksRef.current, { type })
          const body = new FormData()
          const extension = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'
          body.set('audio', audio, 'recording.' + extension)
          const response = await fetch('/api/audio/transcribe', { method: 'POST', body, signal: request.signal })
          if (!response.ok) throw new Error()
          const data = await response.json()
          if (typeof data.text === 'string' && data.text.trim() && !request.signal.aborted) {
            const extra = enhanceTranscription(data.text)
            setPrompt(previous => [previous, extra].filter(Boolean).join('\n'))
          }
        } catch {
          if (!request.signal.aborted) setNotice('Audio transcription failed. Please try again.')
        } finally {
          chunksRef.current = []
          recordRequest.current = null
          if (!request.signal.aborted) setIsTranscribing(false)
        }
      }
      recorder.start()
      setIsRecording(true)
      recordingStartTimeRef.current = Date.now()
      animationFrameRef.current = requestAnimationFrame(visualizeAudio)
    } catch {
      releaseMicrophone()
      recordRequest.current = null
      if (!request.signal.aborted) {
        setNotice('Cannot record audio. Check microphone permissions.')
        setIsRecording(false)
      }
    } finally {
      if (!request.signal.aborted) setRequestingMicrophone(false)
    }
  }

  const stopRecording = () => {
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop()
  }

  useEffect(() => () => {
    generation.current?.abort()
    recordRequest.current?.abort()
    if (mediaRecorderRef.current) mediaRecorderRef.current.onstop = null
    releaseMicrophone()
  }, [])

  // Listing scripts reads Firestore. Keep the demo independent of a configured workspace.
  const viewProjects = async () => {
    setShowNewProject(false)
    if (projectListState === 'loading' || projectListState === 'ready') return
    setProjectListState('loading')
    try {
      const items = await FirestoreSync.listScripts()
      setPastProjects(items.map(item => {
        const created = new Date(String(item.createdAt || ''))
        return {
          id: String(item.id), title: String(item.title || 'Untitled Script'),
          createdAt: Number.isFinite(created.getTime()) ? created.toLocaleDateString() : 'Unknown date',
          targetDuration: Number(item.targetDuration) || 0,
        }
      }))
      setProjectListState('ready')
    } catch {
      setProjectListState('error')
    }
  }

  const deleteProject = async (id: string) => {
    if (deletingId || !confirm('Delete this script from the workspace?')) return
    setDeletingId(id)
    if (await FirestoreSync.deleteScript(id)) {
      try { sessionStorage.removeItem('scribe:pending:' + id) } catch { /* Storage is optional. */ }
      setPastProjects(items => items.filter(item => item.id !== id))
    } else {
      setNotice('The script could not be deleted.')
    }
    setDeletingId(null)
  }

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      {notice && <div role="alert" className="p-3 text-center bg-amber-100">
        {notice} {download && <button className="underline" onClick={downloadResult}>Download script</button>}
      </div>}
      {/* Header */}
      <header inert={showAgentPanel} className="bg-white border-b border-gray-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center py-4">
            <div className="flex items-center space-x-4">
              <svg className="w-8 h-8 text-blue-600" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M19 3H5C3.89543 3 3 3.89543 3 5V19C3 20.1046 3.89543 21 5 21H19C20.1046 21 21 20.1046 21 19V5C21 3.89543 20.1046 3 19 3Z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                <path d="M7 7H17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                <path d="M7 12H17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                <path d="M7 17H13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              <h1 className="text-xl font-semibold text-gray-900">Script Generator</h1>
            </div>
            <button
              onClick={() => showNewProject ? viewProjects() : setShowNewProject(true)}
              disabled={busy}
              className="flex items-center space-x-2 px-4 py-2 bg-gray-900 text-white rounded-md text-sm font-medium hover:bg-gray-800 transition-colors"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              <span>{showNewProject ? 'View all projects' : 'Create new topic'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <div inert={showAgentPanel} className="flex-1 flex flex-col">
        {!showNewProject ? (
          /* Past Projects View */
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full">
            <h2 className="text-2xl font-bold text-gray-900 mb-6">Your Projects</h2>
            
            {projectListState === 'loading' ? (
              <p role="status">Loading projects…</p>
            ) : projectListState === 'error' ? (
              <p role="alert">
                Unable to load previous scripts. Check your workspace connection.{' '}
                <button className="underline" onClick={viewProjects}>Retry</button>
              </p>
            ) : pastProjects.length === 0 ? (
              <div className="text-center py-12">
                <svg className="mx-auto h-12 w-12 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                <h3 className="mt-2 text-sm font-medium text-gray-900">No projects</h3>
                <p className="mt-1 text-sm text-gray-500">Get started by creating a new topic.</p>
                <div className="mt-6">
                  <button
                    onClick={() => setShowNewProject(true)}
                    className="inline-flex items-center px-4 py-2 border border-transparent shadow-sm text-sm font-medium rounded-md text-white bg-blue-600 hover:bg-blue-700"
                  >
                    <svg className="-ml-1 mr-2 h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                    </svg>
                    Create new topic
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {pastProjects.map((project) => (
                  <div
                    key={project.id}
                    className="relative group bg-white rounded-lg shadow hover:shadow-md transition-shadow border border-gray-200 overflow-hidden"
                  >
                    {/* Placeholder for future image */}
                    <div className="h-48 bg-gradient-to-br from-gray-100 to-gray-200 flex items-center justify-center">
                      <svg className="w-16 h-16 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
                      </svg>
                    </div>
                    
                    <a href={'/doc?id=' + encodeURIComponent(project.id)} className="block cursor-pointer p-6">
                      <h3 className="text-lg font-medium text-gray-900 truncate">
                        {project.title || 'Untitled Script'}
                      </h3>
                      <p className="mt-2 text-sm text-gray-500">
                        Created: {project.createdAt}
                      </p>
                      <p className="mt-1 text-sm text-gray-500">
                        Duration: {Math.floor((project.targetDuration || 0) / 60)} minutes
                      </p>
                    </a>
                    
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        deleteProject(project.id)
                      }}
                      disabled={deletingId !== null}
                      aria-label={`Delete ${project.title}`}
                      className="absolute top-2 right-2 p-2 bg-white/90 hover:bg-red-50 rounded-full shadow-sm"
                    >
                      {deletingId === project.id ? (
                        <svg className="w-5 h-5 text-gray-400 animate-spin" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                        </svg>
                      ) : (
                        <svg className="w-5 h-5 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          /* New Project View */
          <div className="flex-1 max-w-3xl w-full mx-auto px-4 py-8 flex flex-col">
          {/* Results */}
          {results.length > 0 && (
            <div className="mb-6 space-y-3">
              <h2 className="text-sm font-medium text-gray-700">Search Results</h2>
              {results.map((result, index) => (
                <div key={index} className="p-3 rounded-lg border border-gray-200 bg-white">
                  <div className="flex gap-3">
                    {result.thumbnail && (
                      <NextImage unoptimized width={96} height={64} referrerPolicy="no-referrer"
                        src={result.thumbnail}
                        alt={result.title}
                        className="w-24 h-16 object-cover rounded"
                      />
                    )}
                    <div className="flex-1 min-w-0">
                      <h3 className="font-medium text-sm text-gray-900 truncate">{result.title}</h3>
                      <p className="text-xs text-gray-600 mt-0.5 line-clamp-2">{result.description}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Prompt Area */}
          <div className="flex-1 flex items-center justify-center">
            <div className="w-full max-w-2xl">
              <h2 id="prompt-heading" className="text-3xl font-normal text-gray-900 text-center mb-8">What do you want to create today?</h2>
              <div className="relative">
                <div className={`relative bg-white rounded-lg shadow-sm overflow-hidden border border-gray-200 ${
                  isEnhancing ? 'rainbow-shadow-effect' : ''
                }`}>
                  <textarea
                    ref={promptInput}
                    aria-labelledby="prompt-heading"
                    aria-describedby="prompt-keys"
                    value={prompt}
                    onChange={(e) => {
                      setPrompt(e.target.value)
                      if (notice === sizeWarning) setNotice('')
                    }}
                    onKeyDown={handleKeyDown}
                    placeholder="Describe your video idea in detail...

Example:
I want to create a biographical video about Marie Curie. The video should explore her revolutionary scientific discoveries, her journey from Poland to France, her pioneering work on radioactivity, becoming the first woman to win a Nobel Prize, and the obstacles she overcame as a woman in the early 20th century scientific world. Include her personal struggles, her partnership with Pierre Curie, and her lasting impact on science and society."
                    className="w-full h-48 p-4 text-gray-900 placeholder-gray-400 bg-white focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600 resize-none border-0 rounded-lg"
                    disabled={busy}
                  />
                
                  {/* Footer with buttons */}
                  <div className="px-3 py-2 bg-gray-50 border-t border-gray-200 flex flex-wrap gap-2 items-center justify-between">
                    <div className="flex items-center gap-1">
                      {/* Voice Recording Button with Audio Level Indicator */}
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => isRecording ? stopRecording() : startRecording()}
                          disabled={testMode || (busy && !isRecording)}
                          className={`p-1.5 rounded transition-all text-xs select-none ${
                            isRecording
                              ? 'bg-red-100 text-red-600 hover:bg-red-200 scale-110'
                              : isTranscribing
                              ? 'text-gray-400 cursor-not-allowed'
                              : 'text-gray-600 hover:bg-gray-200 active:scale-95'
                          }`}
                          title={testMode ? "Recording is unavailable in Test Mode" : isRecording ? "Stop recording" : "Start recording"}
                        >
                          {isTranscribing ? (
                            <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                            </svg>
                          ) : (
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} 
                                d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z"
                              />
                            </svg>
                          )}
                        </button>
                        
                        {/* Debug State Indicator */}
                        {(isRecording || isTranscribing) && (
                          <div className="text-xs px-2 py-1 rounded bg-blue-100 text-blue-800">
                            {isRecording && 'REC'}
                            {isTranscribing && 'TRANSCRIBING'}
                          </div>
                        )}
                        
                        {/* Audio Level Visualizer */}
                        {isRecording && (
                          <div className="flex items-center gap-0.5 px-2">
                            {[...Array(5)].map((_, i) => {
                              // Create varied heights for each bar
                              const variance = 1 - (i * 0.12)
                              const barHeight = Math.max(3, Math.min(24, audioLevel * 40 * variance))
                              return (
                                <div
                                  key={i}
                                  className="w-1.5 bg-red-500 rounded-full transition-all duration-100"
                                  style={{
                                    height: `${barHeight}px`,
                                    opacity: 0.6 + (audioLevel * 0.4),
                                    transform: `scaleY(${1 + audioLevel * 0.3})`,
                                  }}
                                />
                              )
                            })}
                          </div>
                        )}
                      </div>
                      
                      <button
                        disabled={busy}
                        onClick={() => scriptPicker.current?.click()}
                        className="p-1.5 rounded text-gray-600 hover:bg-gray-200 transition-all"
                        title="Insert text from .txt or .md files"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                        </svg>
                      </button>
                    </div>
                    
                    <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
                      <span className="text-xs text-gray-500">
                        {prompt.trim() && `${prompt.trim().split(/\s+/).length} words`}
                      </span>
                      
                      {/* Enhance Context Button */}
                      {prompt.trim() && (
                        <button
                          onClick={enhanceContext}
                          disabled={testMode || busy}
                          className={`px-3 py-1.5 rounded text-sm font-medium transition-all ${
                            testMode || busy
                              ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                              : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                          }`}
                        >
                          {isEnhancing ? (
                            <span className="flex items-center gap-1">
                              <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24">
                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                              </svg>
                              <span>Enhancing...</span>
                            </span>
                          ) : (
                            <span>Enhance Context</span>
                          )}
                        </button>
                      )}
                      
                      {/* Submit button */}
                      <button
                        onClick={handleSubmit}
                        disabled={busy || !prompt.trim()}
                        aria-keyshortcuts="Enter"
                        className={`px-3 py-1.5 rounded text-sm font-medium transition-all ${
                          busy || !prompt.trim()
                            ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                            : 'bg-gray-900 text-white hover:bg-gray-800'
                        }`}
                      >
                        {isLoading ? (
                          <span className="flex items-center gap-1">
                            <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24">
                              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                            </svg>
                            <span>Generating...</span>
                          </span>
                        ) : (
                          <span>Generate</span>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
              <p id="prompt-keys" className="mt-2 text-xs text-gray-600">
                Enter to generate. Shift+Enter for a new line.
              </p>
              
              <details className="mt-4 text-sm text-gray-700">
                <summary className="cursor-pointer font-medium underline underline-offset-2">Open a downloaded copy</summary>
                <p id="copy-hint" className="mt-2 text-xs">
                  Open a Scribe JSON file as a new draft in this tab. The workspace stays unchanged until you save.
                </p>
                <label className="mt-3 flex items-center gap-2">
                  <input type="checkbox" checked={loadImages} disabled={busy}
                    onChange={event => setLoadImages(event.target.checked)} />
                  Load linked images from external sites
                </label>
                <input type="file" accept=".json,application/json" aria-label="Scribe JSON copy"
                  aria-describedby="copy-hint" disabled={busy} onChange={openCopy}
                  className="mt-3 block w-full min-w-0 text-sm file:mr-2 file:rounded-md file:border file:bg-white file:px-3 file:py-2" />
                {copyError && <p role="alert" className="mt-2 text-sm text-red-700">{copyError}</p>}
              </details>

              {/* Test Mode Indicator */}
              {testMode && (
                <div role="status" className="mt-4 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
                  <div className="flex items-center">
                    <svg className="w-5 h-5 text-yellow-600 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                    </svg>
                    <span className="text-sm text-yellow-800">
                      Test Mode uses a sample script. Recording and AI enhancement are disabled.
                    </span>
                  </div>
                </div>
              )}
              
              {/* Advanced Mode Indicator */}
              {useAdvancedGeneration && !testMode && (
                <div className="mt-4 p-3 bg-purple-50 border border-purple-200 rounded-lg">
                  <div className="flex items-center">
                    <svg className="w-5 h-5 text-purple-600 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                    </svg>
                    <span className="text-sm text-purple-800">
                      Advanced AI Mode - Multi-agent system with web research
                    </span>
                  </div>
                </div>
              )}
              
              {/* Options below textarea */}
              <div className="mt-6 p-4 bg-white rounded-lg border border-gray-200">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-3">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Platform</label>
                      <div className="flex flex-wrap gap-2" role="group" aria-label="Platform">
                        {['youtube', 'tiktok', 'instagram'].map((server) => (
                          <button
                            key={server}
                            onClick={() => setMcpServer(server)}
                            aria-pressed={mcpServer === server}
                            className={`px-3 py-1.5 rounded-md text-sm capitalize transition-all ${
                              mcpServer === server
                                ? 'bg-gray-900 text-white'
                                : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                            }`}
                          >
                            {server}
                          </button>
                        ))}
                      </div>
                    </div>


                    <div>
                      <label htmlFor="target-duration" className="block text-sm font-medium text-gray-700 mb-2">
                        Target Duration: {targetDuration}s
                      </label>
                      <input
                        id="target-duration"
                        type="range"
                        min="300"
                        max="3600"
                        step="300"
                        value={targetDuration}
                        onChange={(e) => setTargetDuration(Number(e.target.value))}
                        className="w-full"
                      />
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <label htmlFor="web-search" className="text-sm font-medium text-gray-700">Web Search</label>
                      <button
                        id="web-search"
                        role="switch"
                        aria-checked={searchEnabled}
                        onClick={() => setSearchEnabled(!searchEnabled)}
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                          searchEnabled ? 'bg-gray-900' : 'bg-gray-300'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                            searchEnabled ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between">
                      <label htmlFor="test-mode" className="text-sm font-medium text-gray-700">Test Mode</label>
                      <button
                        id="test-mode"
                        role="switch"
                        aria-checked={testMode}
                        disabled={busy}
                        onClick={() => {
                          const newTestMode = !testMode;
                          setTestMode(newTestMode);
                          if (newTestMode && !prompt.trim()) {
                            setPrompt(testModePrompt);
                          }
                        }}
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                          testMode ? 'bg-yellow-600' : 'bg-gray-300'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                            testMode ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>
                    
                    <div className="flex items-center justify-between">
                      <label htmlFor="advanced-ai" className="text-sm font-medium text-gray-700">Advanced AI</label>
                      <button
                        id="advanced-ai"
                        role="switch"
                        aria-checked={useAdvancedGeneration}
                        onClick={() => setUseAdvancedGeneration(!useAdvancedGeneration)}
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                          useAdvancedGeneration ? 'bg-purple-600' : 'bg-gray-300'
                        }`}
                        title="Use advanced multi-agent system with research capabilities"
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                            useAdvancedGeneration ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    <div>
                      <label htmlFor="custom-scripts" className="block text-sm font-medium text-gray-700 mb-2">
                        Custom Scripts
                      </label>
                      <input
                        ref={scriptPicker}
                        id="custom-scripts"
                        type="file"
                        multiple
                        accept=".txt,.md"
                        disabled={busy}
                        aria-describedby="script-import-hint"
                        onChange={insertScripts}
                        className="w-full text-sm text-gray-900 file:mr-2 file:py-1 file:px-3 file:rounded-md file:border-0 file:text-sm file:bg-gray-100 file:text-gray-700 hover:file:bg-gray-200"
                      />
                      <p id="script-import-hint" className="mt-1 text-xs text-gray-600">
                        Insert local .txt or .md text into the prompt. Review it before sending. Maximum 20,000 characters total.
                      </p>
                      {importing && <p role="status">Reading text…</p>}
                      {importError && <p role="alert" className="mt-1 text-sm text-red-700">{importError}</p>}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          
          {/* See all projects button */}
          <div className="mt-8 text-center">
            <button
              onClick={viewProjects}
              disabled={busy}
              className="text-gray-600 hover:text-gray-900 underline text-sm"
            >
              See all my projects{projectListState === 'ready' && ` (${pastProjects.length})`}
            </button>
          </div>
          
          {/* Recent projects */}
          {pastProjects.length > 0 && (
            <div className="mt-8">
              <h3 className="text-lg font-semibold text-gray-900 mb-4">Recent Projects</h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {pastProjects.slice(0, 3).map((project) => (
                  <div
                    key={project.id}
                    className="relative group bg-white rounded-lg shadow hover:shadow-md transition-shadow border border-gray-200 overflow-hidden"
                  >
                    {/* Placeholder for future image */}
                    <div className="h-32 bg-gradient-to-br from-gray-100 to-gray-200 flex items-center justify-center">
                      <svg className="w-12 h-12 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
                      </svg>
                    </div>
                    
                    <a href={'/doc?id=' + encodeURIComponent(project.id)} className="block cursor-pointer p-4">
                      <h4 className="font-medium text-gray-900 truncate">
                        {project.title || 'Untitled Script'}
                      </h4>
                      <p className="text-sm text-gray-500 mt-1">
                        {project.createdAt}
                      </p>
                      <p className="text-sm text-gray-500">
                        {Math.floor((project.targetDuration || 0) / 60)} minutes
                      </p>
                    </a>
                    
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        deleteProject(project.id)
                      }}
                      disabled={deletingId !== null}
                      aria-label={`Delete ${project.title}`}
                      className="absolute top-2 right-2 p-2 bg-white/90 hover:bg-red-50 rounded-full shadow-sm"
                    >
                      {deletingId === project.id ? (
                        <svg className="w-4 h-4 text-gray-400 animate-spin" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                        </svg>
                      ) : (
                        <svg className="w-4 h-4 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        )}
      </div>
      
      {/* Agent Thinking Panel */}
      <AgentThinkingPanel 
        key={agentSessionId}
        isVisible={showAgentPanel}
        onCancel={() => {
          generation.current?.abort()
          setNotice('Stopped waiting. Check previous scripts before starting another generation.')
        }}
        sessionId={agentSessionId || undefined}
      />
    </div>
  );
}
