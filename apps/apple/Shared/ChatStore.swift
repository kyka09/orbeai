import Foundation
import SwiftUI
#if os(iOS)
import UIKit
#endif

@MainActor
final class ChatStore: ObservableObject {
    @Published var isCheckingSession = true
    @Published var isAuthenticated = false
    @Published var currentUser: String = ""
    @Published var loginError: String?

    @Published var summaries: [ConversationSummary] = []
    @Published var activeConversation: Conversation?
    @Published var selectedMode: ChatMode = .auto
    @Published var draftText: String = ""
    @Published var isStreaming = false
    @Published var avatarState: ChatbotAvatarState = .idle
    @Published var speakingAudioLevel: CGFloat = 0.5
    @Published var errorBanner: String?

    let api: APIClient
    private var streamTask: Task<Void, Never>?
    private var pacerTask: Task<Void, Never>?

    init(api: APIClient = APIClient()) {
        self.api = api
        self.summaries = ConversationCache.loadSummaries()
    }

    func bootstrap() async {
        isCheckingSession = true
        defer { isCheckingSession = false }
        guard KeychainStore.readToken() != nil else {
            isAuthenticated = false
            return
        }
        do {
            let me = try await api.me()
            isAuthenticated = me.authenticated
            currentUser = me.user ?? "root"
            await refreshConversations()
            if activeConversation == nil, let first = summaries.first {
                await openConversation(id: first.id)
            }
        } catch APIError.unauthorized {
            KeychainStore.deleteToken()
            isAuthenticated = false
        } catch {
            isAuthenticated = true
            errorBanner = "Mode hors ligne — historique local affiché."
            if let first = summaries.first {
                activeConversation = ConversationCache.loadConversation(id: first.id)
            }
        }
    }

    func login(username: String, password: String) async {
        loginError = nil
        do {
            let res = try await api.login(username: username.trimmingCharacters(in: .whitespaces), password: password)
            currentUser = res.user ?? username
            isAuthenticated = true
            await refreshConversations()
            if activeConversation == nil { newConversation() }
        } catch {
            loginError = error.localizedDescription
        }
    }

    func logout() async {
        stopStreaming()
        await api.logout()
        ConversationCache.clearAll()
        summaries = []
        activeConversation = nil
        isAuthenticated = false
        currentUser = ""
    }

    func refreshConversations() async {
        do {
            let list = try await api.listConversations()
            summaries = list
            ConversationCache.saveSummaries(list)
            errorBanner = nil
        } catch APIError.unauthorized {
            await logout()
        } catch {
            errorBanner = "Synchronisation impossible : \(error.localizedDescription)"
        }
    }

    func openConversation(id: String) async {
        if let cached = ConversationCache.loadConversation(id: id) {
            activeConversation = cached
        }
        do {
            let conv = try await api.getConversation(id: id)
            activeConversation = conv
            if let m = ChatMode(rawValue: conv.model) { selectedMode = m }
            ConversationCache.saveConversation(conv)
        } catch APIError.unauthorized {
            await logout()
        } catch {
            if activeConversation == nil { errorBanner = error.localizedDescription }
        }
    }

    func newConversation() {
        stopStreaming()
        activeConversation = Conversation(id: "", title: "Nouvelle discussion", model: selectedMode.rawValue, messages: [])
    }

    func deleteConversation(id: String) async {
        summaries.removeAll { $0.id == id }
        ConversationCache.saveSummaries(summaries)
        if activeConversation?.id == id { activeConversation = nil }
        try? await api.deleteConversation(id: id)
    }

    func stopStreaming() {
        streamTask?.cancel()
        streamTask = nil
        pacerTask?.cancel()
        pacerTask = nil
        isStreaming = false
        avatarState = .idle
        speakingAudioLevel = 0.5
    }

    func sendCurrentDraft() {
        let text = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !isStreaming else { return }
        let backup = draftText
        draftText = ""
        hapticLight()

        if activeConversation == nil { newConversation() }
        activeConversation?.messages.append(ChatMessage(role: "user", content: text))
        runStream(draftBackup: backup)
    }

    func regenerateLast() {
        guard !isStreaming, var conv = activeConversation, !conv.messages.isEmpty else { return }
        if conv.messages.last?.role == "assistant" { conv.messages.removeLast() }
        activeConversation = conv
        runStream(draftBackup: "")
    }

    func retryLast() {
        regenerateLast()
    }

    private func runStream(draftBackup: String) {
        guard let conv = activeConversation else { return }
        errorBanner = nil
        isStreaming = true
        avatarState = .thinking
        speakingAudioLevel = 0.5

        let payload = conv.messages
        let placeholder = ChatMessage(role: "assistant", content: "", meta: "Orbe réfléchit…")
        activeConversation?.messages.append(placeholder)
        let assistantId = placeholder.id
        let convId = conv.id.isEmpty ? nil : conv.id
        let mode = selectedMode

        // Buffer de révélation régulée (caractères en attente -> affichage progressif)
        var pendingQueue = ""
        var sseFinished = false
        let startedAt = Date()

        pacerTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { break }
                if !pendingQueue.isEmpty && Date().timeIntervalSince(startedAt) >= 0.35 {
                    if self.avatarState != .speaking {
                        withAnimation(.spring(response: 0.45, dampingFraction: 0.75)) {
                            self.avatarState = .speaking
                        }
                        self.hapticLight()
                    }
                    let rem = pendingQueue.count
                    let step = max(1, min(rem, 1 + rem / 42))
                    let splitIdx = pendingQueue.index(pendingQueue.startIndex, offsetBy: step)
                    let slice = String(pendingQueue[..<splitIdx])
                    pendingQueue.removeSubrange(..<splitIdx)
                    let burst = min(1.0, Double(rem) / 80.0)
                    let wave = 0.5 + 0.5 * sin(Date().timeIntervalSinceReferenceDate * 7.5)
                    self.speakingAudioLevel = CGFloat(0.30 + 0.35 * wave + 0.35 * burst)
                    if let idx = self.activeConversation?.messages.firstIndex(where: { $0.id == assistantId }) {
                        self.activeConversation?.messages[idx].content += slice
                    }
                } else if sseFinished && pendingQueue.isEmpty {
                    break
                }
                try? await Task.sleep(nanoseconds: 16_000_000)
            }
        }

        streamTask = Task {
            do {
                try await api.streamChat(conversationId: convId, model: mode, messages: payload) { [weak self] ev in
                    await MainActor.run {
                        guard let self, let idx = self.activeConversation?.messages.firstIndex(where: { $0.id == assistantId }) else { return }
                        switch ev.type {
                        case "meta":
                            if let cid = ev.conversationId, !cid.isEmpty { self.activeConversation?.id = cid }
                            self.activeConversation?.messages[idx].meta = "\(ev.combo ?? mode.rawValue) → \(ev.provider ?? "")"
                        case "thinking":
                            if self.activeConversation?.messages[idx].content.isEmpty == true {
                                self.activeConversation?.messages[idx].meta = "Réflexion (\(ev.model ?? mode.rawValue))…"
                            }
                        case "delta":
                            if let c = ev.content { pendingQueue += c }
                        case "done":
                            if let cid = ev.conversationId, !cid.isEmpty { self.activeConversation?.id = cid }
                            if let m = ev.model {
                                self.activeConversation?.messages[idx].meta = "\(ev.combo ?? mode.rawValue) → \(m)"
                            }
                        case "error":
                            self.activeConversation?.messages[idx].failed = true
                            self.errorBanner = ev.message ?? "Erreur de streaming"
                        default:
                            break
                        }
                    }
                }
                sseFinished = true
                await pacerTask?.value
                if let updated = self.activeConversation, !updated.id.isEmpty {
                    ConversationCache.saveConversation(updated)
                }
                await self.refreshConversations()
            } catch is CancellationError {
                pacerTask?.cancel()
                if let idx = self.activeConversation?.messages.firstIndex(where: { $0.id == assistantId }) {
                    let prev = self.activeConversation?.messages[idx].meta ?? ""
                    self.activeConversation?.messages[idx].meta = prev + " · Arrêté"
                }
            } catch APIError.unauthorized {
                pacerTask?.cancel()
                await self.logout()
            } catch {
                pacerTask?.cancel()
                if let idx = self.activeConversation?.messages.firstIndex(where: { $0.id == assistantId }) {
                    if self.activeConversation?.messages[idx].content.isEmpty == true {
                        self.activeConversation?.messages[idx].content = "Erreur : \(error.localizedDescription)"
                    }
                    self.activeConversation?.messages[idx].failed = true
                    self.activeConversation?.messages[idx].meta = "Échec réseau"
                }
                if !draftBackup.isEmpty && self.draftText.isEmpty { self.draftText = draftBackup }
                self.errorBanner = error.localizedDescription
            }
            self.isStreaming = false
            withAnimation(.spring(response: 0.45, dampingFraction: 0.75)) {
                self.avatarState = .idle
            }
            self.speakingAudioLevel = 0.5
            self.streamTask = nil
            self.pacerTask = nil
        }
    }

    private func hapticLight() {
        #if os(iOS)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        #endif
    }
}
