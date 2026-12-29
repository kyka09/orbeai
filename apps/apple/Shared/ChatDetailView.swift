import SwiftUI

struct ChatDetailView: View {
    @ObservedObject var store: ChatStore
    @ObservedObject var network: NetworkMonitor
    @State private var userScrolledUp = false
    @FocusState private var inputFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            // En-tête compact avec avatar Orbe lié en temps réel à l'état du générateur
            HStack(spacing: 10) {
                ChatbotOrbAvatarView(
                    state: store.avatarState,
                    size: 32,
                    audioLevel: store.speakingAudioLevel
                )
                VStack(alignment: .leading, spacing: 1) {
                    Text(store.activeConversation?.title.isEmpty == false ? (store.activeConversation?.title ?? "Orbe Pro") : "Orbe Pro")
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                    Text(store.avatarState.displayName)
                        .font(.caption2)
                        .foregroundStyle(store.avatarState == .idle ? .secondary : lavender)
                }
                Spacer()
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            Divider()

            if !network.isConnected || store.errorBanner != nil {
                HStack(spacing: 8) {
                    Image(systemName: network.isConnected ? "exclamationmark.triangle" : "wifi.slash")
                    Text(!network.isConnected ? "Connexion réseau perdue" : (store.errorBanner ?? "Erreur"))
                        .font(.footnote)
                        .lineLimit(2)
                    Spacer()
                    Button("Réessayer") {
                        if store.activeConversation?.messages.last?.failed == true {
                            store.retryLast()
                        } else {
                            Task { await store.refreshConversations() }
                        }
                    }
                    .font(.footnote.weight(.semibold))
                    .buttonStyle(.bordered)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(Color.red.opacity(0.12))
                .foregroundStyle(.red)
            }

            ScrollViewReader { proxy in
                ZStack(alignment: .bottomTrailing) {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 14) {
                            let msgs = store.activeConversation?.messages ?? []
                            if msgs.isEmpty {
                                VStack(spacing: 12) {
                                    ChatbotOrbAvatarView(
                                        state: store.avatarState,
                                        size: 140,
                                        audioLevel: store.speakingAudioLevel
                                    )
                                    Text("Comment puis-je vous aider ?")
                                        .font(.system(.title2, design: .serif).weight(.medium))
                                    Text("Discussions synchronisées dans le cloud sur Mac, iPhone et Web.")
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                        .multilineTextAlignment(.center)
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.top, 72)
                            } else {
                                ForEach(Array(msgs.enumerated()), id: \.element.id) { idx, msg in
                                    messageRow(msg, isLast: idx == msgs.count - 1)
                                        .id(msg.id)
                                }
                            }
                            Color.clear.frame(height: 1).id("BOTTOM")
                        }
                        .padding()
                    }
                    #if os(iOS)
                    .scrollDismissesKeyboard(.interactively)
                    #endif
                    .simultaneousGesture(
                        DragGesture().onChanged { val in
                            if val.translation.height > 12 { userScrolledUp = true }
                        }
                    )
                    .onChange(of: store.activeConversation?.messages.last?.content) { _ in
                        if !userScrolledUp {
                            withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo("BOTTOM", anchor: .bottom) }
                        }
                    }

                    if userScrolledUp {
                        Button {
                            userScrolledUp = false
                            withAnimation { proxy.scrollTo("BOTTOM", anchor: .bottom) }
                        } label: {
                            Image(systemName: "arrow.down.circle.fill")
                                .font(.title2)
                                .padding(10)
                        }
                        .buttonStyle(.plain)
                        .padding(8)
                    }
                }
            }

            Divider()
            composerBar
        }
    }

    private let lavender = Color(red: 0.61, green: 0.45, blue: 0.87)

    @ViewBuilder
    private func messageRow(_ msg: ChatMessage, isLast: Bool) -> some View {
        let isUser = msg.role == "user"
        VStack(alignment: isUser ? .trailing : .leading, spacing: 6) {
            Group {
                if isUser {
                    Text(msg.content)
                        .padding(12)
                        .background(Color.secondary.opacity(0.14), in: RoundedRectangle(cornerRadius: 16))
                } else if isLast {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Spacer()
                            ChatbotOrbAvatarView(
                                state: store.avatarState,
                                size: 88,
                                audioLevel: store.speakingAudioLevel
                            )
                            Spacer()
                        }
                        MarkdownMessageView(text: msg.content.isEmpty ? (msg.meta ?? "Orbe réfléchit…") : msg.content)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.vertical, 4)
                } else {
                    HStack(alignment: .top, spacing: 10) {
                        ChatbotOrbAvatarView(state: .idle, size: 32, isAnimating: false)
                            .padding(.top, 2)
                        MarkdownMessageView(text: msg.content)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.vertical, 4)
                }
            }
            .frame(maxWidth: .infinity, alignment: isUser ? .trailing : .leading)

            if !isUser {
                HStack(spacing: 10) {
                    if let meta = msg.meta {
                        Text(meta).font(.caption2).foregroundStyle(.secondary)
                    }
                    if !msg.content.isEmpty {
                        Button("Copier") { copyToClipboard(msg.content) }
                            .font(.caption2)
                            .buttonStyle(.borderless)
                    }
                    if isLast && !store.isStreaming {
                        Button("Régénérer") { store.regenerateLast() }
                            .font(.caption2)
                            .buttonStyle(.borderless)
                    }
                    if msg.failed == true {
                        Button("Réessayer") { store.retryLast() }
                            .font(.caption2)
                            .buttonStyle(.borderless)
                    }
                }
            }
        }
    }

    private var composerBar: some View {
        HStack(alignment: .bottom, spacing: 10) {
            #if os(macOS)
            MacComposerField(text: $store.draftText, onSend: { store.sendCurrentDraft() })
                .frame(minHeight: 36, maxHeight: 120)
            #else
            TextField("Écris ton message…", text: $store.draftText, axis: .vertical)
                .lineLimit(1...6)
                .textFieldStyle(.roundedBorder)
                .focused($inputFocused)
            #endif

            if store.isStreaming {
                Button("Stop", role: .destructive) { store.stopStreaming() }
                    .buttonStyle(.borderedProminent)
                    .tint(.red)
            } else {
                Button {
                    userScrolledUp = false
                    store.sendCurrentDraft()
                } label: {
                    Image(systemName: "arrow.up.circle.fill").font(.title2).foregroundStyle(lavender)
                }
                .buttonStyle(.plain)
                .disabled(store.draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }
}

#if os(macOS)
import AppKit

/// Champ texte macOS : Entrée envoie, Shift+Entrée insère un retour à la ligne.
struct MacComposerField: NSViewRepresentable {
    @Binding var text: String
    var onSend: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        let tv = scroll.documentView as! NSTextView
        tv.delegate = context.coordinator
        tv.font = .systemFont(ofSize: 14)
        tv.isRichText = false
        tv.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        return scroll
    }

    func updateNSView(_ nsView: NSScrollView, context: Context) {
        let tv = nsView.documentView as! NSTextView
        if tv.string != text { tv.string = text }
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: MacComposerField
        init(_ parent: MacComposerField) { self.parent = parent }
        func textDidChange(_ notification: Notification) {
            if let tv = notification.object as? NSTextView { parent.text = tv.string }
        }
        func textView(_ textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
            if commandSelector == #selector(NSResponder.insertNewline(_:)) {
                let shift = NSApp.currentEvent?.modifierFlags.contains(.shift) == true
                if !shift {
                    parent.onSend()
                    return true
                }
            }
            return false
        }
    }
}
#endif
