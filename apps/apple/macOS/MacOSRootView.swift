import SwiftUI

struct MacOSRootView: View {
    @ObservedObject var store: ChatStore
    @ObservedObject var network: NetworkMonitor
    @State private var selectedId: String?

    var body: some View {
        Group {
            if store.isCheckingSession {
                VStack(spacing: 14) {
                    ChatbotOrbAvatarView(state: .thinking, size: 88)
                    Text("Connexion…").font(.subheadline).foregroundStyle(.secondary)
                }
            } else if !store.isAuthenticated {
                LoginView(store: store)
            } else {
                NavigationSplitView {
                    VStack(spacing: 0) {
                        HStack(spacing: 8) {
                            ChatbotOrbAvatarView(
                                state: store.avatarState,
                                size: 32,
                                audioLevel: store.speakingAudioLevel
                            )
                            Text("Orbe Pro")
                                .font(.system(.headline, design: .serif).weight(.medium))
                            Spacer()
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        Divider()

                        List(selection: $selectedId) {
                            ForEach(store.summaries) { item in
                                Text(item.title)
                                    .lineLimit(1)
                                    .tag(item.id)
                                    .contextMenu {
                                        Button("Supprimer", role: .destructive) {
                                            Task { await store.deleteConversation(id: item.id) }
                                        }
                                    }
                            }
                        }
                        .onChange(of: selectedId) { newId in
                            if let id = newId { Task { await store.openConversation(id: id) } }
                        }

                        Divider()
                        HStack {
                            Text(store.currentUser).font(.caption).foregroundStyle(.secondary)
                            Spacer()
                            Button("Déconnexion") { Task { await store.logout() } }
                                .buttonStyle(.borderless)
                                .font(.caption)
                        }
                        .padding(10)
                    }
                    .navigationSplitViewColumnWidth(min: 200, ideal: 240)
                    .toolbar {
                        ToolbarItem {
                            Button { store.newConversation() } label: { Image(systemName: "square.and.pencil") }
                                .help("Nouvelle discussion (⌘N)")
                        }
                    }
                } detail: {
                    ChatDetailView(store: store, network: network)
                        .toolbar {
                            ToolbarItem {
                                Picker("Modèle", selection: $store.selectedMode) {
                                    ForEach(ChatMode.allCases) { mode in Text(mode.label).tag(mode) }
                                }
                                .pickerStyle(.segmented)
                            }
                        }
                }
            }
        }
    }
}
