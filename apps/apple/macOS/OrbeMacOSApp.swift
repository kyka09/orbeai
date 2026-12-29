import SwiftUI

@main
struct OrbeMacOSApp: App {
    @StateObject private var store = ChatStore()
    @StateObject private var network = NetworkMonitor()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup("Orbe Pro") {
            MacOSRootView(store: store, network: network)
                .frame(minWidth: 820, minHeight: 560)
                .task { await store.bootstrap() }
                .onChange(of: scenePhase) { phase in
                    if phase == .active && store.isAuthenticated && !store.isStreaming {
                        Task { await store.refreshConversations() }
                    }
                }
        }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("Nouvelle discussion") {
                    store.newConversation()
                }
                .keyboardShortcut("n", modifiers: .command)
            }
        }
    }
}
