import Foundation

enum APIError: LocalizedError {
    case unauthorized
    case server(String)
    case invalidURL

    var errorDescription: String? {
        switch self {
        case .unauthorized: return "Session expirée. Veuillez vous reconnecter."
        case .server(let msg): return msg
        case .invalidURL: return "URL serveur invalide."
        }
    }
}

final class APIClient {
    static let defaultBaseURL = URL(string: "https://orbeai-pro.vercel.app")!
    let baseURL: URL
    private let session: URLSession

    init(baseURL: URL = APIClient.defaultBaseURL) {
        self.baseURL = baseURL
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 60
        cfg.timeoutIntervalForResource = 300
        self.session = URLSession(configuration: cfg)
    }

    private func makeRequest(path: String, method: String = "GET", body: Data? = nil, auth: Bool = true) -> URLRequest {
        var req = URLRequest(url: baseURL.appendingPathComponent(path))
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if auth, let token = KeychainStore.readToken() {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        req.httpBody = body
        return req
    }

    func login(username: String, password: String) async throws -> LoginResponse {
        let payload = try JSONSerialization.data(withJSONObject: ["username": username, "password": password])
        let (data, resp) = try await session.data(for: makeRequest(path: "api/auth/login", method: "POST", body: payload, auth: false))
        let http = resp as? HTTPURLResponse
        let decoded = try JSONDecoder().decode(LoginResponse.self, from: data)
        guard http?.statusCode == 200, let token = decoded.token else {
            throw APIError.server(decoded.error ?? "Identifiant ou mot de passe incorrect")
        }
        KeychainStore.saveToken(token)
        return decoded
    }

    func me() async throws -> MeResponse {
        let (data, resp) = try await session.data(for: makeRequest(path: "api/auth/me"))
        guard (resp as? HTTPURLResponse)?.statusCode == 200 else {
            throw APIError.unauthorized
        }
        return try JSONDecoder().decode(MeResponse.self, from: data)
    }

    func logout() async {
        _ = try? await session.data(for: makeRequest(path: "api/auth/logout", method: "POST"))
        KeychainStore.deleteToken()
    }

    func listConversations() async throws -> [ConversationSummary] {
        let (data, resp) = try await session.data(for: makeRequest(path: "api/conversations"))
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 { throw APIError.unauthorized }
        guard code == 200 else { throw APIError.server("Erreur HTTP \(code)") }
        return try JSONDecoder().decode(ConversationsListResponse.self, from: data).conversations
    }

    func getConversation(id: String) async throws -> Conversation {
        let (data, resp) = try await session.data(for: makeRequest(path: "api/conversations/\(id)"))
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 { throw APIError.unauthorized }
        guard code == 200 else { throw APIError.server("Conversation introuvable") }
        return try JSONDecoder().decode(ConversationDetailResponse.self, from: data).conversation
    }

    func deleteConversation(id: String) async throws {
        let (_, resp) = try await session.data(for: makeRequest(path: "api/conversations/\(id)", method: "DELETE"))
        if (resp as? HTTPURLResponse)?.statusCode == 401 { throw APIError.unauthorized }
    }

    func streamChat(
        conversationId: String?,
        model: ChatMode,
        messages: [ChatMessage],
        onEvent: @escaping @Sendable (SSEEvent) async -> Void
    ) async throws {
        var dict: [String: Any] = [
            "model": model.rawValue,
            "messages": messages.map { ["role": $0.role, "content": $0.content] }
        ]
        if let cid = conversationId { dict["conversationId"] = cid }
        let payload = try JSONSerialization.data(withJSONObject: dict)
        let req = makeRequest(path: "api/chat", method: "POST", body: payload)

        let (bytes, resp) = try await session.bytes(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 { throw APIError.unauthorized }
        guard code == 200 else { throw APIError.server("Erreur proxy (HTTP \(code))") }

        let decoder = JSONDecoder()
        for try await line in bytes.lines {
            try Task.checkCancellation()
            guard line.hasPrefix("data:") else { continue }
            let raw = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
            if raw.isEmpty || raw == "[DONE]" { continue }
            if let data = raw.data(using: .utf8),
               let ev = try? decoder.decode(SSEEvent.self, from: data) {
                await onEvent(ev)
            }
        }
    }
}
