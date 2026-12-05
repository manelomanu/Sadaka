// Android Studio puts a "foojay resolver" plugin here, which lets Gradle DOWNLOAD a JDK at build
// time to satisfy a toolchain request. That is exactly what a reproducible build must not do: the
// JDK would come from the network, by a redirect, resolved as "any vendor" on the day of the
// build. It is not here on purpose. The JDK is the one in the container (reproducible/Dockerfile),
// and nothing else; `gradle/gradle-daemon-jvm.properties` is not published either, for the same
// reason. See reproducible/README.md.
pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "Sadaka Probe"
include(":app")
