import SwiftUI

struct IOSRootView: View {
    @ObservedObject var store: ChatStore
    @ObservedObject var network: NetworkMonitor
    @State private var showHistory = false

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
                NavigationStack {
                    ChatDetailView(store: store, network: network)
                        .navigationTitle("Orbe Pro")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) {
                                Button { showHistory = true } label: { Image(systemName: "line.3.horizontal") }
                            }
                            ToolbarItem(placement: .principal) {
                                Picker("Modèle", selection: $store.selectedMode) {
                                    ForEach(ChatMode.allCases) { mode in Text(mode.label).tag(mode) }
                                }
                                .pickerStyle(.menu)
                            }
                            ToolbarItem(placement: .topBarTrailing) {
                                Button { store.newConversation() } label: { Image(systemName: "square.and.pencil") }
                            }
                        }
                        .sheet(isPresented: $showHistory) {
                            NavigationStack {
                                List {
                                    ForEach(store.summaries) { item in
                                        Button {
                                            showHistory = false
                                            Task { await store.openConversation(id: item.id) }
                                        } label: {
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(item.title).font(.body).foregroundStyle(.primary)
                                                if let p = item.preview, !p.isEmpty {
                                                    Text(p).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                                                }
                                            }
                                        }
                                    }
                                    .onDelete { offsets in
                                        for i in offsets {
                                            let id = store.summaries[i].id
                                            Task { await store.deleteConversation(id: id) }
                                        }
                                    }
                                }
                                .navigationTitle("Historique")
                                .toolbar {
                                    ToolbarItem(placement: .topBarLeading) {
                                        Button("Déconnexion", role: .destructive) {
                                            showHistory = false
                                            Task { await store.logout() }
                                        }
                                    }
                                    ToolbarItem(placement: .topBarTrailing) {
                                        Button("Fermer") { showHistory = false }
                                    }
                                }
                            }
                        }
                }
            }
        }
    }
}
