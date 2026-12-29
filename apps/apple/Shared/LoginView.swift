import SwiftUI

struct LoginView: View {
    @ObservedObject var store: ChatStore
    @State private var username = ""
    @State private var password = ""
    @State private var showPassword = false
    @State private var loading = false

    private let lavender = Color(red: 0.61, green: 0.45, blue: 0.87)

    var body: some View {
        VStack(spacing: 20) {
            Spacer()
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Spacer()
                    ChatbotOrbAvatarView(state: loading ? .thinking : .speaking, size: 124)
                    Spacer()
                }
                Text("Orbe Pro")
                    .font(.system(.largeTitle, design: .serif).weight(.medium))
                    .frame(maxWidth: .infinity, alignment: .center)
                Text("Connecte-toi pour retrouver tes discussions sur tous tes appareils.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)

                if let err = store.loginError {
                    Text(err)
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
                }

                TextField("Identifiant", text: $username)
                    .textFieldStyle(.roundedBorder)
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    #endif

                HStack {
                    Group {
                        if showPassword {
                            TextField("Mot de passe", text: $password)
                        } else {
                            SecureField("Mot de passe", text: $password)
                        }
                    }
                    .textFieldStyle(.roundedBorder)

                    Button {
                        showPassword.toggle()
                    } label: {
                        Image(systemName: showPassword ? "eye.slash" : "eye")
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Afficher ou masquer le mot de passe")
                }

                Button {
                    submit()
                } label: {
                    if loading {
                        ProgressView().frame(maxWidth: .infinity)
                    } else {
                        Text("Se connecter").fontWeight(.semibold).frame(maxWidth: .infinity)
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(lavender)
                .controlSize(.large)
                .disabled(loading || username.isEmpty || password.isEmpty)
            }
            .padding(24)
            .frame(maxWidth: 380)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24))
            .overlay(RoundedRectangle(cornerRadius: 24).stroke(lavender.opacity(0.24), lineWidth: 1))
            Spacer()
        }
        .padding()
        .tint(lavender)
        .onSubmit { submit() }
    }

    private func submit() {
        guard !loading, !username.isEmpty, !password.isEmpty else { return }
        loading = true
        Task {
            await store.login(username: username, password: password)
            loading = false
            if store.isAuthenticated { password = "" }
        }
    }
}
