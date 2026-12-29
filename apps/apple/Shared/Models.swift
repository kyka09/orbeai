import Foundation

enum ChatMode: String, CaseIterable, Identifiable, Codable {
    case auto = "auto"
    case codeFree = "code-free"
    case freeMax = "free-max"
    case visionFree = "vision-free"

    var id: String { rawValue }
    var label: String {
        switch self {
        case .auto: return "Auto"
        case .codeFree: return "Code"
        case .freeMax: return "Rapide"
        case .visionFree: return "Vision"
        }
    }
}

struct ChatMessage: Identifiable, Codable, Equatable {
    var id: String = UUID().uuidString
    let role: String // "user" | "assistant"
    var content: String
    var meta: String?
    var failed: Bool?

    enum CodingKeys: String, CodingKey {
        case id, role, content, meta, failed
    }

    init(id: String = UUID().uuidString, role: String, content: String, meta: String? = nil, failed: Bool? = nil) {
        self.id = id
        self.role = role
        self.content = content
        self.meta = meta
        self.failed = failed
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = (try? c.decode(String.self, forKey: .id)) ?? UUID().uuidString
        self.role = try c.decode(String.self, forKey: .role)
        self.content = (try? c.decode(String.self, forKey: .content)) ?? ""
        self.meta = try? c.decode(String.self, forKey: .meta)
        self.failed = try? c.decode(Bool.self, forKey: .failed)
    }
}

struct ConversationSummary: Identifiable, Codable, Equatable {
    let id: String
    var title: String
    var model: String?
    var createdAt: String?
    var updatedAt: String?
    var messageCount: Int?
    var preview: String?
}

struct Conversation: Identifiable, Codable, Equatable {
    var id: String
    var title: String
    var model: String
    var createdAt: String?
    var updatedAt: String?
    var messages: [ChatMessage]
}

struct LoginResponse: Codable {
    let ok: Bool?
    let token: String?
    let user: String?
    let error: String?
}

struct MeResponse: Codable {
    let authenticated: Bool
    let user: String?
}

struct ConversationsListResponse: Codable {
    let conversations: [ConversationSummary]
}

struct ConversationDetailResponse: Codable {
    let conversation: Conversation
}

struct SSEEvent: Decodable {
    let type: String
    let conversationId: String?
    let combo: String?
    let provider: String?
    let model: String?
    let content: String?
    let message: String?
}
