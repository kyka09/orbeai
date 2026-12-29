import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

struct MarkdownMessageView: View {
    let text: String

    private enum Segment: Identifiable {
        case prose(Int, String)
        case code(Int, String, String)
        var id: Int {
            switch self {
            case .prose(let i, _), .code(let i, _, _): return i
            }
        }
    }

    private var segments: [Segment] {
        var result: [Segment] = []
        let lines = text.components(separatedBy: "\n")
        var inCode = false
        var lang = ""
        var buf: [String] = []
        var idx = 0

        for line in lines {
            if line.hasPrefix("```") {
                if inCode {
                    result.append(.code(idx, lang.isEmpty ? "code" : lang, buf.joined(separator: "\n")))
                    idx += 1; buf = []; lang = ""; inCode = false
                } else {
                    if !buf.isEmpty { result.append(.prose(idx, buf.joined(separator: "\n"))); idx += 1; buf = [] }
                    lang = String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                    inCode = true
                }
            } else {
                buf.append(line)
            }
        }
        if !buf.isEmpty {
            if inCode { result.append(.code(idx, lang.isEmpty ? "code" : lang, buf.joined(separator: "\n"))) }
            else { result.append(.prose(idx, buf.joined(separator: "\n"))) }
        }
        return result
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(segments) { seg in
                switch seg {
                case .prose(_, let content):
                    if let attr = try? AttributedString(markdown: content, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
                        Text(attr).textSelection(.enabled)
                    } else {
                        Text(content).textSelection(.enabled)
                    }
                case .code(_, let lang, let code):
                    VStack(alignment: .leading, spacing: 0) {
                        HStack {
                            Text(lang).font(.caption2).foregroundStyle(.secondary)
                            Spacer()
                            Button("Copier") { copyToClipboard(code) }
                                .font(.caption2)
                                .buttonStyle(.borderless)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Color.primary.opacity(0.08))

                        ScrollView(.horizontal, showsIndicators: false) {
                            Text(code)
                                .font(.system(.footnote, design: .monospaced))
                                .textSelection(.enabled)
                                .padding(10)
                        }
                    }
                    .background(Color.black.opacity(0.85))
                    .foregroundStyle(Color.white)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                }
            }
        }
    }
}

func copyToClipboard(_ text: String) {
    #if os(iOS)
    UIPasteboard.general.string = text
    #elseif os(macOS)
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    #endif
}
