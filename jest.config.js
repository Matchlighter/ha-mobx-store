module.exports = {
    "roots": [
        "<rootDir>"
    ],
    "transform": {
        "^.+\\.jsx?$": "babel-jest",
        "^.+\\.tsx?$": "ts-jest"
    },
    "transformIgnorePatterns": [
        "node_modules/(?!(@matchlighter)/)"
    ],
}