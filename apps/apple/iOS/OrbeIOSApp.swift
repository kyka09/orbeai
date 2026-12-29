import SwiftUI

@main
struct OrbeIOSApp: App {
    @StateObject private var store = ChatStore()
    @StateObject private var network = NetworkMonitor()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            IOSRootView(store: store, network: network)
                .task { await store.bootstrap() }
                .onChange(of: scenePhase) { phase in
                    if phase == .active && store.isAuthenticated && !store.isStreaming {
                        Task { await store.refreshConversations() }
                    }
                }
        }
    }
}
