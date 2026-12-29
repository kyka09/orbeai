import Foundation

enum ConversationCache {
    private static var cacheDir: URL {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("OrbeProCache", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    static func saveSummaries(_ list: [ConversationSummary]) {
        let url = cacheDir.appendingPathComponent("summaries.json")
        if let data = try? JSONEncoder().encode(list) {
            try? data.write(to: url, options: .atomic)
        }
    }

    static func loadSummaries() -> [ConversationSummary] {
        let url = cacheDir.appendingPathComponent("summaries.json")
        guard let data = try? Data(contentsOf: url),
              let list = try? JSONDecoder().decode([ConversationSummary].self, from: data) else {
            return []
        }
        return list
    }

    static func saveConversation(_ conv: Conversation) {
        let url = cacheDir.appendingPathComponent("\(conv.id).json")
        if let data = try? JSONEncoder().encode(conv) {
            try? data.write(to: url, options: .atomic)
        }
    }

    static func loadConversation(id: String) -> Conversation? {
        let url = cacheDir.appendingPathComponent("\(id).json")
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Conversation.self, from: data)
    }

    static func clearAll() {
        try? FileManager.default.removeItem(at: cacheDir)
    }
}
